package chuno

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/db/dbgen"
	"github.com/fateh999/chuno/internal/storage"
)

// Messages on the Storage page.
const (
	msgPickProvider    = "Pick a provider."
	msgBadEndpoint     = "Enter the S3 address, like https://s3.example.com, with no bucket or folder after it."
	msgBadBucket       = "Bucket names are 3 to 63 lowercase letters, digits, dots or dashes."
	msgNoAccessKey     = "Enter the access key ID."
	msgNoSecretKey     = "Enter the secret access key."
	msgStorageLocked   = "Storage is set by the install and can't be changed here."
	msgNoStorage       = "Connect storage first."
	msgStorageBusy     = "Storage was just changed. Try again."
	msgTestDenied      = "The bucket refused these keys. Check that the key can read and write this bucket."
	msgTestNoBucket    = "There's no bucket with that name at this address."
	msgTestUnreachable = "Can't reach that address. Check the endpoint."
	msgTestPublic      = "Anyone can read this bucket. Make it private, then try again."
	msgTestOther       = "The bucket didn't work as expected. Check the settings and try again."
)

// Connection sources in storage_configs.
const (
	sourceInstall = "install"
	sourceApp     = "app"
)

// storageAPI serves the Storage page. Only the owner can use it.
type storageAPI struct {
	*authAPI
	sealer *storage.Sealer
	// client talks to buckets for connection tests. It never follows
	// redirects: a signed request has no reason to be sent elsewhere.
	client *http.Client
	limits LimitsFunc
}

func newStorageAPI(a *authAPI, limits LimitsFunc) *storageAPI {
	sealer, err := storage.NewSealer(a.cfg.SecretKey)
	if err != nil {
		panic(err) // only fails for a bad key length, which is fixed
	}
	return &storageAPI{
		authAPI: a,
		sealer:  sealer,
		client: &http.Client{
			Timeout:       30 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		limits: limits,
	}
}

func (s *storageAPI) routes(r chi.Router) {
	r.Group(func(r chi.Router) {
		r.Use(s.requirePermission(auth.PermStorageManage))
		r.Get("/api/storage", s.status)
		r.Post("/api/storage", s.save)
		r.Post("/api/storage/test", s.test)
	})
}

type storageTest struct {
	Write  bool `json:"write"`
	Read   bool `json:"read"`
	Delete bool `json:"delete"`
}

type storageConnection struct {
	// Source is "install" (S3_* variables) or "app" (the Storage page).
	Source string `json:"source"`
	// Provider, Endpoint and Bucket are empty for install storage: the
	// install's details stay with whoever set it up.
	Provider string `json:"provider,omitempty"`
	Endpoint string `json:"endpoint,omitempty"`
	Bucket   string `json:"bucket,omitempty"`
	// Test is the last connection test, nil before the first.
	Test     *storageTest `json:"test"`
	TestedAt *time.Time   `json:"testedAt"`
	// Failure is empty while the last test passed. See storage.Failure.
	Failure      string     `json:"failure"`
	FailingSince *time.Time `json:"failingSince"`
}

type storageUsage struct {
	Bytes     int64 `json:"bytes"`
	Photos    int64 `json:"photos"`
	Galleries int64 `json:"galleries"`
}

type storageStatus struct {
	// Connection is nil when no storage is connected.
	Connection *storageConnection `json:"connection"`
	// Editable is STORAGE_SETTINGS_EDITABLE: whether the owner may connect
	// their own bucket.
	Editable bool         `json:"editable"`
	Usage    storageUsage `json:"usage"`
	// LimitGB is the storage limit, 0 for none.
	LimitGB int `json:"limitGB"`
}

type storageSaveError struct {
	apiError
	// Test is each step's result when the test ran.
	Test *storageTest `json:"test,omitempty"`
}

// GET /api/storage: the Storage card.
func (s *storageAPI) status(w http.ResponseWriter, r *http.Request) {
	var cur *dbgen.StorageConfig
	err := s.storageTx(r, func(q *dbgen.Queries) error {
		var err error
		cur, err = s.current(r, q)
		return err
	})
	s.writeStatus(w, r, cur, err)
}

// writeStatus answers with the card for cur (nil: not connected).
func (s *storageAPI) writeStatus(w http.ResponseWriter, r *http.Request, cur *dbgen.StorageConfig, err error) {
	if err != nil {
		s.serverError(w, r, err)
		return
	}
	resp := storageStatus{Editable: s.cfg.StorageSettingsEditable}
	if cur != nil {
		resp.Connection = toConnection(cur)
	}
	err = s.db.Tx(r, func(q *dbgen.Queries) error {
		u, err := q.StorageUsage(r.Context())
		resp.Usage = storageUsage{Bytes: u.Bytes, Photos: u.Photos, Galleries: u.Galleries}
		return err
	})
	if err == nil {
		var l Limits
		l, err = s.limits(r)
		resp.LimitGB = l.MaxStorageGB
	}
	if err != nil {
		s.serverError(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, resp)
}

func toConnection(c *dbgen.StorageConfig) *storageConnection {
	conn := &storageConnection{Source: c.Source, Failure: c.Failure}
	if c.Source == sourceApp {
		conn.Provider, conn.Endpoint, conn.Bucket = c.Provider, c.Endpoint, c.Bucket
	}
	if c.TestedAt.Valid && c.TestWrite != nil && c.TestRead != nil && c.TestDelete != nil {
		conn.Test = &storageTest{Write: *c.TestWrite, Read: *c.TestRead, Delete: *c.TestDelete}
		conn.TestedAt = &c.TestedAt.Time
	}
	if c.FailingSince.Valid {
		conn.FailingSince = &c.FailingSince.Time
	}
	return conn
}

// POST /api/storage/test runs the connection test on the current storage and
// keeps the result for the card.
func (s *storageAPI) test(w http.ResponseWriter, r *http.Request) {
	var cur *dbgen.StorageConfig
	err := s.storageTx(r, func(q *dbgen.Queries) error {
		var err error
		cur, err = s.current(r, q)
		return err
	})
	if err != nil {
		s.serverError(w, r, err)
		return
	}
	if cur == nil {
		writeJSON(w, http.StatusConflict, apiError{Error: msgNoStorage})
		return
	}
	// The test talks to the bucket outside any transaction.
	var res storage.Result
	if b, err := s.bucketFor(cur); err != nil {
		res = storage.Result{Failure: storage.FailKeys, Detail: err.Error()}
	} else {
		res = storage.Check(r.Context(), s.client, b)
	}
	if !res.OK() {
		s.logger.WarnContext(r.Context(), "storage test failed", "failure", res.Failure, "detail", res.Detail)
	}
	err = s.db.Tx(r, func(q *dbgen.Queries) error {
		row, err := recordTest(r, q, cur, res)
		cur = &row
		return err
	})
	s.writeStatus(w, r, cur, err)
}

func recordTest(r *http.Request, q *dbgen.Queries, c *dbgen.StorageConfig, res storage.Result) (dbgen.StorageConfig, error) {
	return q.RecordStorageTest(r.Context(), dbgen.RecordStorageTestParams{
		ID: c.ID, TestWrite: &res.Write, TestRead: &res.Read, TestDelete: &res.Delete,
		Failure: string(res.Failure), FailureDetail: res.Detail,
	})
}

type storageSaveRequest struct {
	Provider        string `json:"provider"`
	Endpoint        string `json:"endpoint"`
	Bucket          string `json:"bucket"`
	AccessKeyID     string `json:"accessKeyId"`
	SecretAccessKey string `json:"secretAccessKey"`
}

// POST /api/storage tests a bucket and, if every step passes, makes it the
// storage for new galleries. New keys for the current bucket replace the old
// ones, so its galleries keep working.
func (s *storageAPI) save(w http.ResponseWriter, r *http.Request) {
	if !s.cfg.StorageSettingsEditable {
		writeJSON(w, http.StatusForbidden, apiError{Error: msgStorageLocked})
		return
	}
	var req storageSaveRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	b, field, msg := s.bucketFromRequest(req)
	if msg != "" {
		writeJSON(w, http.StatusBadRequest, apiError{msg, field})
		return
	}
	res := storage.Check(r.Context(), s.client, b)
	test := &storageTest{Write: res.Write, Read: res.Read, Delete: res.Delete}
	if !res.OK() {
		s.logger.WarnContext(r.Context(), "storage test failed", "failure", res.Failure, "detail", res.Detail)
		writeJSON(w, http.StatusUnprocessableEntity, storageSaveError{apiError{Error: failureMessage(res.Failure)}, test})
		return
	}

	sealed := s.sealer.Seal(b.SecretAccessKey, b.AccessKeyID)
	var cur dbgen.StorageConfig
	err := s.db.Tx(r, func(q *dbgen.Queries) error {
		old, err := q.GetCurrentStorageConfig(r.Context())
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if err == nil && old.Source == sourceApp && old.Endpoint == b.Endpoint && old.Bucket == b.Name && old.Prefix == b.Prefix {
			err = q.UpdateStorageKeys(r.Context(), dbgen.UpdateStorageKeysParams{ID: old.ID, AccessKeyID: b.AccessKeyID, SecretKeyEnc: sealed})
			cur = old
		} else {
			if err := q.RetireStorageConfigs(r.Context()); err != nil {
				return err
			}
			cur, err = q.CreateStorageConfig(r.Context(), dbgen.CreateStorageConfigParams{
				Source: sourceApp, Provider: string(b.Provider), Endpoint: b.Endpoint, Region: b.Region,
				Bucket: b.Name, Prefix: b.Prefix, AccessKeyID: b.AccessKeyID, SecretKeyEnc: sealed,
			})
		}
		if err != nil {
			return err
		}
		cur, err = recordTest(r, q, &cur, res)
		return err
	})
	if isUniqueViolation(err) {
		writeJSON(w, http.StatusConflict, apiError{Error: msgStorageBusy})
		return
	}
	s.writeStatus(w, r, &cur, err)
}

// bucketFromRequest checks the form. On a problem it returns the field and
// the message for it.
func (s *storageAPI) bucketFromRequest(req storageSaveRequest) (b *storage.Bucket, field, msg string) {
	p := storage.Provider(req.Provider)
	if !storage.ValidProvider(p) {
		return nil, "provider", msgPickProvider
	}
	endpoint, err := storage.CheckEndpoint(req.Endpoint)
	if err != nil {
		return nil, "endpoint", msgBadEndpoint
	}
	name := strings.TrimSpace(req.Bucket)
	if storage.CheckBucketName(name) != nil {
		return nil, "bucket", msgBadBucket
	}
	id := strings.TrimSpace(req.AccessKeyID)
	if id == "" || len(id) > 256 {
		return nil, "accessKeyId", msgNoAccessKey
	}
	secret := strings.TrimSpace(req.SecretAccessKey)
	if secret == "" || len(secret) > 256 {
		return nil, "secretAccessKey", msgNoSecretKey
	}
	return &storage.Bucket{
		Provider: p, Endpoint: endpoint, Region: storage.RegionFor(p, endpoint), Name: name,
		Prefix: s.cfg.S3.Prefix, AccessKeyID: id, SecretAccessKey: secret,
	}, "", ""
}

func failureMessage(f storage.Failure) string {
	switch f {
	case storage.FailDenied:
		return msgTestDenied
	case storage.FailNoBucket:
		return msgTestNoBucket
	case storage.FailUnreachable:
		return msgTestUnreachable
	case storage.FailPublic:
		return msgTestPublic
	}
	return msgTestOther
}

// current returns the storage new galleries use, or nil when none is
// connected. Storage from the S3_* variables gets a row the first time it is
// seen (and a new one if the variables point somewhere else), so galleries can
// keep which storage they were made with.
func (s *storageAPI) current(r *http.Request, q *dbgen.Queries) (*dbgen.StorageConfig, error) {
	return s.currentIn(r.Context(), q)
}

// currentIn is current outside a request, for background jobs.
func (s *storageAPI) currentIn(ctx context.Context, q *dbgen.Queries) (*dbgen.StorageConfig, error) {
	env := s.cfg.S3
	row, err := q.GetCurrentStorageConfig(ctx)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		if !env.Configured() {
			return nil, nil
		}
	case err != nil:
		return nil, err
	case row.Source == sourceApp:
		return &row, nil
	case env.Configured() && row.Endpoint == env.Endpoint && row.Bucket == env.Bucket && row.Prefix == env.Prefix:
		return &row, nil
	default:
		// The S3_* variables were changed or removed since this row was made.
		if err := q.RetireStorageConfigs(ctx); err != nil {
			return nil, err
		}
		if !env.Configured() {
			return nil, nil
		}
	}
	p := storage.GuessProvider(env.Endpoint)
	row, err = q.CreateStorageConfig(ctx, dbgen.CreateStorageConfigParams{
		Source: sourceInstall, Provider: string(p), Endpoint: env.Endpoint, Region: storage.RegionFor(p, env.Endpoint),
		Bucket: env.Bucket, Prefix: env.Prefix,
	})
	return &row, err
}

// storageTx is db.Tx, tried once more if another request made the install
// row at the same moment.
func (s *storageAPI) storageTx(r *http.Request, fn func(q *dbgen.Queries) error) error {
	err := s.db.Tx(r, fn)
	if isUniqueViolation(err) {
		err = s.db.Tx(r, fn)
	}
	return err
}

func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

// bucketFor returns the bucket and keys for a storage row. Install storage
// takes its keys from the S3_* variables; app storage decrypts its own.
func (s *storageAPI) bucketFor(c *dbgen.StorageConfig) (*storage.Bucket, error) {
	b := &storage.Bucket{
		Provider: storage.Provider(c.Provider), Endpoint: c.Endpoint, Region: c.Region,
		Name: c.Bucket, Prefix: c.Prefix, AccessKeyID: c.AccessKeyID,
	}
	if c.Source == sourceInstall {
		if c.Endpoint != s.cfg.S3.Endpoint || c.Bucket != s.cfg.S3.Bucket {
			return nil, errors.New("install storage changed: its keys are gone")
		}
		b.AccessKeyID, b.SecretAccessKey = s.cfg.S3.AccessKeyID, s.cfg.S3.SecretAccessKey
		return b, nil
	}
	secret, err := s.sealer.Open(c.SecretKeyEnc, c.AccessKeyID)
	b.SecretAccessKey = secret
	return b, err
}

// storageReady is the dashboard checklist's "Storage connected": storage is
// set and its last test, if any, passed.
func storageReady(r *http.Request, q *dbgen.Queries, envConfigured bool) (bool, error) {
	row, err := q.GetCurrentStorageConfig(r.Context())
	if errors.Is(err, pgx.ErrNoRows) {
		return envConfigured, nil
	}
	return err == nil && row.Failure == "", err
}
