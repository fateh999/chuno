package chuno

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/backup"
	"github.com/fateh999/chuno/internal/db/dbgen"
	"github.com/fateh999/chuno/internal/jobs"
	"github.com/fateh999/chuno/internal/storage"
	"github.com/fateh999/chuno/internal/version"
)

// Backup jobs. The nightly one runs at 2 AM server time; "Back up now"
// queues a one-off. Both make the same backup (see internal/backup).
const (
	jobNightlyBackup = "backup_nightly"
	jobBackupNow     = "backup_now"
	backupHour       = 2
)

var backupJobs = []string{jobNightlyBackup, jobBackupNow}

// downloadValidity is how long a "Download latest" link works.
const downloadValidity = 5 * time.Minute

// Why a backup failed, for the Backups card. The job tries again.
const (
	msgBackupNoStorage   = "Storage isn't connected."
	msgBackupKeys        = "The storage keys can't be read. Enter them again on this page."
	msgBackupDenied      = "The bucket refused the backup. Check that the key can write to it."
	msgBackupNoBucket    = "The bucket wasn't found."
	msgBackupUnreachable = "Couldn't reach the bucket."
	msgBackupUpload      = "The bucket didn't take the backup."
	msgBackupExport      = "Couldn't read the data to back up."
	msgNoBackups         = "There's no backup in this bucket yet."
	msgBackupList        = "Couldn't reach the bucket. Try again."
)

// backupsAPI serves the Backups card on the Storage page. Only the owner can
// use it, and only while BACKUPS_ENABLED is true: otherwise the routes are
// not there (404) and the job never runs.
type backupsAPI struct {
	*storageAPI
	queue *jobs.Queue
	// upload sends backups to the bucket. It allows more time than the
	// connection test's client.
	upload *http.Client
}

func newBackupsAPI(s *storageAPI, queue *jobs.Queue) *backupsAPI {
	return &backupsAPI{storageAPI: s, queue: queue, upload: &http.Client{
		Timeout:       5 * time.Minute,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

func (b *backupsAPI) jobs(q *jobs.Queue) {
	q.Daily(jobNightlyBackup, backupHour, 0, b.nightlyJob)
	q.Handle(jobBackupNow, b.backupNowJob)
}

func (b *backupsAPI) routes(r chi.Router) {
	r.Group(func(r chi.Router) {
		r.Use(b.requirePermission(auth.PermStorageManage))
		r.Get("/api/backups", b.status)
		r.Put("/api/backups", b.save)
		r.Post("/api/backups/run", b.run)
		r.Get("/api/backups/latest", b.latest)
		r.Get("/api/backups/files", b.files)
		r.Post("/api/backups/restore", b.restore)
	})
}

type backupStatus struct {
	// On is the card's switch for the nightly backup.
	On           bool       `json:"on"`
	LastBackupAt *time.Time `json:"lastBackupAt"`
	// LastBackupBytes is the last backup's size, 0 before the first.
	LastBackupBytes int64 `json:"lastBackupBytes"`
	// Running: a backup is being made, or is queued and not tried yet.
	Running bool `json:"running"`
	// Error is why the last backup failed, "" when it worked.
	Error    string     `json:"error"`
	FailedAt *time.Time `json:"failedAt"`
}

// GET /api/backups
func (b *backupsAPI) status(w http.ResponseWriter, r *http.Request) {
	b.writeStatus(w, r, nil)
}

func (b *backupsAPI) writeStatus(w http.ResponseWriter, r *http.Request, err error) {
	var resp backupStatus
	if err == nil {
		err = b.db.Tx(r, func(q *dbgen.Queries) error {
			s, err := q.GetStudioSettings(r.Context())
			if err != nil {
				return err
			}
			resp.On, resp.LastBackupBytes, resp.Error = s.BackupsOn, s.LastBackupBytes, s.BackupError
			resp.LastBackupAt, resp.FailedAt = timePtr(s.LastBackupAt.Time, s.LastBackupAt.Valid), timePtr(s.BackupFailedAt.Time, s.BackupFailedAt.Valid)
			resp.Running, err = q.JobsActive(r.Context(), dbgen.JobsActiveParams{Kinds: backupJobs, Now: ts(time.Now())})
			return err
		})
	}
	if err != nil {
		b.serverError(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, resp)
}

// PUT /api/backups {"on": bool}: the nightly backup's switch.
func (b *backupsAPI) save(w http.ResponseWriter, r *http.Request) {
	var req struct {
		On bool `json:"on"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	b.writeStatus(w, r, b.db.Tx(r, func(q *dbgen.Queries) error { return q.SetBackupsOn(r.Context(), req.On) }))
}

// POST /api/backups/run: Back up now. A backup that is waiting to try
// again is moved to now instead of queueing another.
func (b *backupsAPI) run(w http.ResponseWriter, r *http.Request) {
	err := b.db.Tx(r, func(q *dbgen.Queries) error {
		n, err := q.RetryJobsNow(r.Context(), dbgen.RetryJobsNowParams{Kind: jobBackupNow, Now: ts(time.Now())})
		if err != nil || n > 0 {
			return err
		}
		return jobs.Enqueue(r.Context(), q, jobBackupNow, struct{}{}, jobs.Options{})
	})
	if err == nil && b.queue != nil {
		b.queue.Wake()
	}
	b.writeStatus(w, r, err)
}

type backupDownload struct {
	URL      string `json:"url"`
	FileName string `json:"fileName"`
	Bytes    int64  `json:"bytes"`
}

// GET /api/backups/latest: a link to the newest backup in the current
// bucket. The file comes straight from the bucket, never through us.
func (b *backupsAPI) latest(w http.ResponseWriter, r *http.Request) {
	bucket := b.currentBucket(w, r)
	if bucket == nil {
		return
	}
	objects, err := bucket.List(r.Context(), b.client, backup.Folder)
	if err != nil {
		b.logger.WarnContext(r.Context(), "backup list failed", "err", err)
		writeJSON(w, http.StatusBadGateway, apiError{Error: msgBackupList})
		return
	}
	keys := make([]string, len(objects))
	for i, o := range objects {
		keys[i] = o.Key
	}
	key := backup.Latest(keys)
	if key == "" {
		writeJSON(w, http.StatusNotFound, apiError{Error: msgNoBackups})
		return
	}
	link, err := bucket.PresignDownload(r.Context(), key, backup.FileName(key), backup.ContentType, time.Now(), downloadValidity)
	if err != nil {
		b.serverError(w, r, err)
		return
	}
	resp := backupDownload{URL: link, FileName: backup.FileName(key)}
	for _, o := range objects {
		if o.Key == key {
			resp.Bytes = o.Size
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, resp)
}

// currentBucket is the bucket backups go to. When there is none it answers
// the request and returns nil.
func (b *backupsAPI) currentBucket(w http.ResponseWriter, r *http.Request) *storage.Bucket {
	var cur *dbgen.StorageConfig
	err := b.storageTx(r, func(q *dbgen.Queries) error {
		var err error
		cur, err = b.current(r, q)
		return err
	})
	if err != nil {
		b.serverError(w, r, err)
		return nil
	}
	if cur == nil {
		writeJSON(w, http.StatusConflict, apiError{Error: msgNoStorage})
		return nil
	}
	bucket, err := b.bucketFor(cur)
	if err != nil {
		writeJSON(w, http.StatusConflict, apiError{Error: msgBackupKeys})
		return nil
	}
	return bucket
}

// nightlyJob backs up unless the card's switch is off. A studio with no
// owner yet is skipped: a fresh install pointed at an old bucket must not
// push empty backups over the real ones before it is restored.
func (b *backupsAPI) nightlyJob(ctx context.Context, j jobs.Job) error {
	var on bool
	err := b.db.InSchema(ctx, j.Schema, func(q *dbgen.Queries) error {
		s, err := q.GetStudioSettings(ctx)
		if err != nil {
			return err
		}
		users, err := q.CountUsers(ctx)
		on = s.BackupsOn && users > 0
		return err
	})
	if err != nil || !on {
		return err
	}
	return b.backupNowJob(ctx, j)
}

// backupNowJob makes a backup and records how it went for the card. A
// failure is returned, so the queue tries again with backoff.
func (b *backupsAPI) backupNowJob(ctx context.Context, j jobs.Job) error {
	now := time.Now()
	size, err := b.backup(ctx, j.Schema, now)
	// Record the outcome even if the job's time ran out.
	rctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	recErr := b.db.InSchema(rctx, j.Schema, func(q *dbgen.Queries) error {
		if err != nil {
			return q.RecordBackupFailure(rctx, dbgen.RecordBackupFailureParams{BackupError: backupMessage(err), BackupFailedAt: ts(time.Now())})
		}
		return q.RecordBackup(rctx, dbgen.RecordBackupParams{LastBackupAt: ts(now), LastBackupBytes: size})
	})
	return errors.Join(err, recErr)
}

// backupFailure is a failed backup with the card's words for it.
type backupFailure struct {
	msg string
	err error
}

func (f *backupFailure) Error() string { return fmt.Sprintf("%s (%v)", f.msg, f.err) }
func (f *backupFailure) Unwrap() error { return f.err }

func failBackup(msg string, err error) error { return &backupFailure{msg, err} }

func backupMessage(err error) string {
	if f, ok := errors.AsType[*backupFailure](err); ok {
		return f.msg
	}
	return msgBackupUpload
}

// backup exports schema to a temporary file, uploads it to backups/ in the
// current bucket, then deletes all but the newest backup.Keep backups. It
// returns the backup's size.
func (b *backupsAPI) backup(ctx context.Context, schema string, now time.Time) (int64, error) {
	var cur *dbgen.StorageConfig
	err := b.db.InSchema(ctx, schema, func(q *dbgen.Queries) error {
		var err error
		cur, err = b.currentIn(ctx, q)
		return err
	})
	if isUniqueViolation(err) { // a request made the install row at the same moment
		err = b.db.InSchema(ctx, schema, func(q *dbgen.Queries) error {
			var err error
			cur, err = b.currentIn(ctx, q)
			return err
		})
	}
	if err != nil {
		return 0, err
	}
	if cur == nil {
		return 0, failBackup(msgBackupNoStorage, errors.New("no storage"))
	}
	bucket, err := b.bucketFor(cur)
	if err != nil {
		return 0, failBackup(msgBackupKeys, err)
	}

	// Rows stream to a temporary file, not memory. A PUT needs the size up
	// front, so the upload starts once the file is complete.
	f, err := os.CreateTemp("", "chuno-backup-*.json.gz")
	if err != nil {
		return 0, failBackup(msgBackupExport, err)
	}
	defer func() {
		_ = f.Close()
		_ = os.Remove(f.Name())
	}()
	err = b.db.Snapshot(ctx, schema, func(tx pgx.Tx) error {
		_, err := backup.Export(ctx, tx, f, version.Version, now)
		return err
	})
	if err != nil {
		return 0, failBackup(msgBackupExport, err)
	}
	size, err := f.Seek(0, io.SeekCurrent)
	if err == nil {
		_, err = f.Seek(0, io.SeekStart)
	}
	if err != nil {
		return 0, failBackup(msgBackupExport, err)
	}

	if err := bucket.Upload(ctx, b.upload, backup.Key(now), backup.ContentType, f, size); err != nil {
		return 0, failBackup(uploadMessage(err), err)
	}
	b.prune(ctx, bucket)
	return size, nil
}

func uploadMessage(err error) string {
	if ue, ok := errors.AsType[*storage.UploadError](err); ok {
		switch ue.Failure {
		case storage.FailDenied:
			return msgBackupDenied
		case storage.FailNoBucket:
			return msgBackupNoBucket
		case storage.FailUnreachable:
			return msgBackupUnreachable
		}
	}
	return msgBackupUpload
}

// prune deletes the oldest backups past backup.Keep. The new backup is
// already safe, so a failure here is only logged: the next backup tries
// again.
func (b *backupsAPI) prune(ctx context.Context, bucket *storage.Bucket) {
	objects, err := bucket.List(ctx, b.client, backup.Folder)
	if err != nil {
		b.logger.WarnContext(ctx, "backup: can't list old backups", "err", err)
		return
	}
	keys := make([]string, len(objects))
	for i, o := range objects {
		keys[i] = o.Key
	}
	for _, k := range backup.Expired(keys, backup.Keep) {
		if err := bucket.Delete(ctx, b.client, k); err != nil {
			b.logger.WarnContext(ctx, "backup: can't delete an old backup", "key", k, "err", err)
		}
	}
}

func ts(t time.Time) pgtype.Timestamptz { return pgtype.Timestamptz{Time: t, Valid: true} }

func timePtr(t time.Time, valid bool) *time.Time {
	if !valid {
		return nil
	}
	return &t
}
