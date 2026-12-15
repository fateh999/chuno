package chuno

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/fateh999/chuno/internal/backup"
	"github.com/fateh999/chuno/internal/db/dbgen"
	"github.com/fateh999/chuno/internal/storage"
	"github.com/fateh999/chuno/migrations"
)

// Restoring a backup (#27). Backups are only ever read from the studio's
// bucket: no endpoint takes an uploaded file.

// confirmWord is what the owner types to confirm a restore.
const confirmWord = "RESTORE"

// restoreTimeout bounds reading the backup, the backup of now and the
// restore itself. They go on if the browser leaves.
const restoreTimeout = 10 * time.Minute

// Messages on the Restore screens.
const (
	msgPickBackup    = "Pick a backup."
	msgTypeRestore   = "Type RESTORE to confirm."
	msgBackupGone    = "That backup isn't in the bucket anymore. Pick another."
	msgBackupRead    = "Couldn't read that backup from the bucket. Try again."
	msgBackupNewer   = "This backup was made by a newer version of Chuno Photos (%s). Update this server, then restore."
	msgBackupInvalid = "This file isn't a backup this server can restore. Nothing was changed."
	msgRestoreFailed = "The backup couldn't be restored. Nothing was changed."
	msgNoOwnerInFile = "This backup has no studio owner in it. Nothing was changed."
	msgSafetyBackup  = "Couldn't save a backup of right now, so nothing was restored. %s"
)

// restoreSkip are sign-in tables that are emptied, not restored. Emptying
// sessions logs everyone out (sessions are rows, checked on every request).
// Recovery codes and reset links are one-time credentials that may have
// been used or revoked since the backup.
var restoreSkip = []string{"sessions", "recovery_codes", "reset_links"}

var errNoOwnerInFile = errors.New("restore: no owner in the backup")

// backupFile is one backup in the bucket.
type backupFile struct {
	Key       string    `json:"key"`
	CreatedAt time.Time `json:"createdAt"`
	Bytes     int64     `json:"bytes"`
}

// listBackups returns the bucket's backups, newest first. Other files in
// the folder are left out.
func listBackups(ctx context.Context, client *http.Client, bucket *storage.Bucket) ([]backupFile, error) {
	objects, err := bucket.List(ctx, client, backup.Folder)
	if err != nil {
		return nil, err
	}
	files := []backupFile{}
	for _, o := range objects {
		if at, ok := backup.TimeOf(o.Key); ok {
			files = append(files, backupFile{Key: o.Key, CreatedAt: at, Bytes: o.Size})
		}
	}
	slices.SortFunc(files, func(a, b backupFile) int { return strings.Compare(b.Key, a.Key) })
	return files, nil
}

// fetchBackup reads one backup from the bucket into memory. On failure it
// answers the request and returns nil.
func (s *storageAPI) fetchBackup(ctx context.Context, w http.ResponseWriter, r *http.Request, client *http.Client, bucket *storage.Bucket, key string) *backup.Backup {
	b, err := readBackupFile(ctx, client, bucket, key)
	switch {
	case errors.Is(err, storage.ErrNotFound):
		writeJSON(w, http.StatusNotFound, apiError{Error: msgBackupGone})
	case errors.Is(err, errNotABackup):
		s.logger.WarnContext(ctx, "restore: not a backup", "key", key, "err", err)
		writeJSON(w, http.StatusUnprocessableEntity, apiError{Error: msgBackupInvalid})
	case err != nil:
		s.logger.WarnContext(ctx, "restore: can't read the backup", "key", key, "err", err)
		writeJSON(w, http.StatusBadGateway, apiError{Error: msgBackupRead})
	default:
		if err := backup.CheckVersion(b, migrations.Latest()); err != nil {
			s.restoreError(w, r, err)
			return nil
		}
		return b
	}
	return nil
}

var errNotABackup = errors.New("not a backup")

// readBackupFile reads and decodes one backup from the bucket.
func readBackupFile(ctx context.Context, client *http.Client, bucket *storage.Bucket, key string) (*backup.Backup, error) {
	body, err := bucket.Open(ctx, client, key, backup.MaxSize)
	if errors.Is(err, storage.ErrTooLarge) {
		return nil, fmt.Errorf("%w: %w", errNotABackup, err)
	}
	if err != nil {
		return nil, err
	}
	defer func() { _ = body.Close() }()
	b, err := backup.Decode(body)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", errNotABackup, err)
	}
	return b, nil
}

// restoreSchema puts b into schema in one transaction: before runs once the
// tables are locked, after once the rows are in. An error anywhere leaves
// the data as it was.
func (s *storageAPI) restoreSchema(ctx context.Context, schema string, b *backup.Backup, before, after func(q *dbgen.Queries) error) error {
	return s.db.Write(ctx, schema, func(tx pgx.Tx) error {
		_, err := backup.Restore(ctx, tx, b, backup.RestoreOptions{
			Latest:       migrations.Latest(),
			Skip:         restoreSkip,
			SkipJobKinds: backupJobs,
			Before: func(_ context.Context, tx pgx.Tx) error {
				if before == nil {
					return nil
				}
				return before(dbgen.New(tx))
			},
			After: func(ctx context.Context, tx pgx.Tx) error {
				q := dbgen.New(tx)
				// A studio needs its settings row and an owner to log in with.
				if _, err := q.GetStudioSettings(ctx); errors.Is(err, pgx.ErrNoRows) {
					return errNoOwnerInFile
				} else if err != nil {
					return err
				}
				var owners int
				if err := tx.QueryRow(ctx, "SELECT count(*) FROM users WHERE role = $1", roleOwner).Scan(&owners); err != nil {
					return err
				}
				if owners != 1 {
					return errNoOwnerInFile
				}
				if after == nil {
					return nil
				}
				return after(q)
			},
		})
		return err
	})
}

// restoreError answers a restore that didn't happen. Nothing was changed.
func (s *storageAPI) restoreError(w http.ResponseWriter, r *http.Request, err error) {
	if ne, ok := errors.AsType[*backup.NewerError](err); ok {
		v := ne.AppVersion
		if v == "" {
			v = fmt.Sprintf("schema %d", ne.SchemaVersion)
		}
		writeJSON(w, http.StatusConflict, apiError{Error: fmt.Sprintf(msgBackupNewer, v)})
		return
	}
	var pgErr *pgconn.PgError
	switch {
	case errors.Is(err, errNoOwnerInFile):
		writeJSON(w, http.StatusUnprocessableEntity, apiError{Error: msgNoOwnerInFile})
	case isInvalidBackup(err):
		s.logger.WarnContext(r.Context(), "restore refused", "err", err)
		writeJSON(w, http.StatusUnprocessableEntity, apiError{Error: msgBackupInvalid})
	case errors.As(err, &pgErr) && pgErr.Code != "55P03": // not a lock timeout
		s.logger.WarnContext(r.Context(), "restore failed", "err", err)
		writeJSON(w, http.StatusUnprocessableEntity, apiError{Error: msgRestoreFailed})
	default:
		s.serverError(w, r, err)
	}
}

func isInvalidBackup(err error) bool {
	_, ok := errors.AsType[*backup.InvalidError](err)
	return ok
}

// GET /api/backups/files: the backups in the current bucket, newest first.
func (b *backupsAPI) files(w http.ResponseWriter, r *http.Request) {
	bucket := b.currentBucket(w, r)
	if bucket == nil {
		return
	}
	files, err := listBackups(r.Context(), b.client, bucket)
	if err != nil {
		b.logger.WarnContext(r.Context(), "backup list failed", "err", err)
		writeJSON(w, http.StatusBadGateway, apiError{Error: msgBackupList})
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"backups": files})
}

type restoreRequest struct {
	Key     string `json:"key"`
	Confirm string `json:"confirm"`
}

// POST /api/backups/restore {"key", "confirm": "RESTORE"}: reads the backup
// from the bucket, saves a backup of now, then restores in one transaction
// and logs everyone out.
func (b *backupsAPI) restore(w http.ResponseWriter, r *http.Request) {
	var req restoreRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	if strings.TrimSpace(req.Confirm) != confirmWord {
		writeJSON(w, http.StatusBadRequest, apiError{msgTypeRestore, "confirm"})
		return
	}
	if !backup.IsKey(req.Key) {
		writeJSON(w, http.StatusBadRequest, apiError{Error: msgPickBackup})
		return
	}
	schema, err := b.db.SchemaOf(r)
	if err != nil {
		b.serverError(w, r, err)
		return
	}
	bucket := b.currentBucket(w, r)
	if bucket == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), restoreTimeout)
	defer cancel()
	// Read it first: the backup of now may prune the oldest one.
	file := b.fetchBackup(ctx, w, r, b.upload, bucket, req.Key)
	if file == nil {
		return
	}
	now := time.Now()
	size, err := b.backup(ctx, schema, now)
	if err != nil {
		b.logger.WarnContext(ctx, "restore: backup of now failed", "err", err)
		writeJSON(w, http.StatusBadGateway, apiError{Error: fmt.Sprintf(msgSafetyBackup, backupMessage(err))})
		return
	}
	err = b.restoreSchema(ctx, schema, file, nil, func(q *dbgen.Queries) error {
		// The card shows the backup just made, not the restored one's.
		return q.RecordBackup(ctx, dbgen.RecordBackupParams{LastBackupAt: ts(now), LastBackupBytes: size})
	})
	if err != nil {
		b.restoreError(w, r, err)
		return
	}
	b.logger.InfoContext(ctx, "backup restored", "key", req.Key, "user_id", userOf(r).ID, "backup_of_now", backup.Key(now))
	b.cookies.Clear(w, r)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
