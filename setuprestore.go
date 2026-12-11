package chuno

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/fateh999/chuno/internal/backup"
	"github.com/fateh999/chuno/internal/db/dbgen"
	"github.com/fateh999/chuno/internal/storage"
)

// Restore on a fresh install: instead of creating an owner, the Setup
// screen restores the studio from a backup in a bucket. The setup code
// gates it exactly like setup, it counts against the same rate limit, and
// it is refused once the studio has any user.
//
// The bucket is the one typed in, or the S3_* storage when the form leaves
// it empty. Typed-in details are only used to read the backup: the restored
// storage connections become the studio's storage, as they were. Each
// restored app connection to the same bucket and STORAGE_PREFIX gets the
// keys just typed in, so its galleries load even under a new SECRET_KEY.
// Connections to other buckets keep their stored keys, which only open with
// the old SECRET_KEY; the Storage page asks for them again.

const msgSetupBucket = "Couldn't list backups in this bucket. Check the endpoint, bucket and keys."

var errSetupDone = errors.New("restore: the studio already has users")

type setupRestoreRequest struct {
	Code            string `json:"code"`
	Endpoint        string `json:"endpoint"`
	Bucket          string `json:"bucket"`
	AccessKeyID     string `json:"accessKeyId"`
	SecretAccessKey string `json:"secretAccessKey"`
	// Key is the backup to restore, "" for the latest.
	Key string `json:"key"`
}

type setupBackupsResponse struct {
	// Bucket is the bucket's name, "" for the install's own storage.
	Bucket  string       `json:"bucket"`
	Backups []backupFile `json:"backups"`
	// Latest describes the newest backup, nil if it can't be read.
	Latest *backupSummary `json:"latest"`
}

type backupSummary struct {
	StudioName string `json:"studioName"`
	Galleries  int    `json:"galleries"`
	Members    int    `json:"members"`
}

func (b *backupsAPI) setupRoutes(r chi.Router) {
	r.Post("/api/setup/backups", b.setupBackups)
	r.Post("/api/setup/restore", b.setupRestore)
}

// setupBucket checks a Setup-screen restore request like setup checks its
// form, then returns the bucket it names and whether its keys were typed
// in. On a problem it answers the request and returns nil.
func (b *backupsAPI) setupBucket(w http.ResponseWriter, r *http.Request, req *setupRestoreRequest) (*storage.Bucket, bool) {
	if !b.cfg.SetupCodeEnabled {
		writeJSON(w, http.StatusNotFound, apiError{Error: "not found"})
		return nil, false
	}
	if !b.limit(w, r) || !decodeJSON(w, r, req) {
		return nil, false
	}
	if !b.setup.Active() {
		writeJSON(w, http.StatusConflict, apiError{Error: msgSetupDone})
		return nil, false
	}
	if strings.TrimSpace(req.Code) == "" {
		writeJSON(w, http.StatusBadRequest, apiError{msgNoCode, "code"})
		return nil, false
	}
	if !b.setup.Check(req.Code) {
		writeJSON(w, http.StatusForbidden, apiError{msgWrongCode, "code"})
		return nil, false
	}
	var users int64
	err := b.db.Tx(r, func(q *dbgen.Queries) error {
		var err error
		users, err = q.CountUsers(r.Context())
		return err
	})
	if err != nil {
		b.serverError(w, r, err)
		return nil, false
	}
	if users > 0 {
		b.setup.Use()
		writeJSON(w, http.StatusConflict, apiError{Error: msgSetupDone})
		return nil, false
	}

	typed := req.Endpoint != "" || req.Bucket != "" || req.AccessKeyID != "" || req.SecretAccessKey != ""
	if !typed && b.cfg.S3.Configured() {
		env := b.cfg.S3
		p := storage.GuessProvider(env.Endpoint)
		return &storage.Bucket{
			Provider: p, Endpoint: env.Endpoint, Region: storage.RegionFor(p, env.Endpoint), Name: env.Bucket,
			Prefix: env.Prefix, AccessKeyID: env.AccessKeyID, SecretAccessKey: env.SecretAccessKey,
		}, false
	}
	bucket, field, msg := b.bucketFromRequest(storageSaveRequest{
		Provider: string(storage.GuessProvider(strings.TrimSpace(req.Endpoint))), Endpoint: req.Endpoint,
		Bucket: req.Bucket, AccessKeyID: req.AccessKeyID, SecretAccessKey: req.SecretAccessKey,
	})
	if msg != "" {
		writeJSON(w, http.StatusBadRequest, apiError{msg, field})
		return nil, false
	}
	return bucket, true
}

// POST /api/setup/backups: the backups in a bucket, and what the newest
// one holds.
func (b *backupsAPI) setupBackups(w http.ResponseWriter, r *http.Request) {
	var req setupRestoreRequest
	bucket, typed := b.setupBucket(w, r, &req)
	if bucket == nil {
		return
	}
	files, err := listBackups(r.Context(), b.client, bucket)
	if err != nil {
		b.logger.WarnContext(r.Context(), "setup restore: can't list backups", "err", err)
		writeJSON(w, http.StatusBadGateway, apiError{Error: msgSetupBucket})
		return
	}
	if len(files) == 0 {
		writeJSON(w, http.StatusNotFound, apiError{Error: msgNoBackups})
		return
	}
	resp := setupBackupsResponse{Backups: files}
	if typed {
		resp.Bucket = bucket.Name
	}
	if latest, err := readBackupFile(r.Context(), b.upload, bucket, files[0].Key); err == nil {
		resp.Latest = summarize(latest)
	} else {
		b.logger.WarnContext(r.Context(), "setup restore: can't read the latest backup", "err", err)
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, resp)
}

// summarize counts what a backup holds, for "Friend Studios · 4 galleries
// · 3 team members".
func summarize(b *backup.Backup) *backupSummary {
	s := &backupSummary{}
	for _, t := range b.Tables {
		for _, raw := range t.Rows {
			var row struct {
				Name      string  `json:"name"`
				DeletedAt *string `json:"deleted_at"`
			}
			if json.Unmarshal(raw, &row) != nil {
				continue
			}
			switch t.Name {
			case "studio_settings":
				s.StudioName = row.Name
			case "galleries":
				if row.DeletedAt == nil {
					s.Galleries++
				}
			case "users":
				s.Members++
			}
		}
	}
	return s
}

// POST /api/setup/restore: restores a backup (the latest unless key is
// given) into this fresh studio. Then the old logins work; nobody is
// signed in.
func (b *backupsAPI) setupRestore(w http.ResponseWriter, r *http.Request) {
	var req setupRestoreRequest
	bucket, typed := b.setupBucket(w, r, &req)
	if bucket == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), restoreTimeout)
	defer cancel()
	key := req.Key
	if key == "" {
		files, err := listBackups(ctx, b.client, bucket)
		if err != nil {
			b.logger.WarnContext(ctx, "setup restore: can't list backups", "err", err)
			writeJSON(w, http.StatusBadGateway, apiError{Error: msgSetupBucket})
			return
		}
		if len(files) == 0 {
			writeJSON(w, http.StatusNotFound, apiError{Error: msgNoBackups})
			return
		}
		key = files[0].Key
	}
	if !backup.IsKey(key) {
		writeJSON(w, http.StatusBadRequest, apiError{Error: msgPickBackup})
		return
	}
	file := b.fetchBackup(ctx, w, r, b.upload, bucket, key)
	if file == nil {
		return
	}
	schema, err := b.db.SchemaOf(r)
	if err != nil {
		b.serverError(w, r, err)
		return
	}
	err = b.restoreSchema(ctx, schema, file,
		func(q *dbgen.Queries) error {
			// Checked again with the tables locked: an owner made at the same
			// moment wins, and this restore changes nothing.
			n, err := q.CountUsers(ctx)
			if err == nil && n > 0 {
				err = errSetupDone
			}
			return err
		},
		func(q *dbgen.Queries) error {
			if !typed {
				return nil
			}
			_, err := q.RekeyStorageConfigs(ctx, dbgen.RekeyStorageConfigsParams{
				AccessKeyID: bucket.AccessKeyID, SecretKeyEnc: b.sealer.Seal(bucket.SecretAccessKey, bucket.AccessKeyID),
				Endpoint: bucket.Endpoint, Bucket: bucket.Name, Prefix: bucket.Prefix,
			})
			return err
		})
	if errors.Is(err, errSetupDone) {
		b.setup.Use()
		writeJSON(w, http.StatusConflict, apiError{Error: msgSetupDone})
		return
	}
	if err != nil {
		b.restoreError(w, r, err)
		return
	}
	b.setup.Use()
	b.limiter.Reset(clientIPOf(r))
	b.logger.InfoContext(ctx, "studio restored from a backup at setup", "key", key, "schema_version", file.SchemaVersion)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
