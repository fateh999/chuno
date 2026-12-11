package chuno

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/backup"
	"github.com/fateh999/chuno/internal/jobs"
)

// newBackupTest is newAuthTest with a job queue the test runs by hand.
func newBackupTest(t *testing.T, env ...map[string]string) (*authTest, *jobs.Queue) {
	t.Helper()
	a := newAuthTest(t, env...)
	q := jobs.New(a.pool, []string{a.schema}, quietLogger)
	a.h = newRouter(a.cfg, Options{}, a.db, q, quietLogger, a.setup)
	return a, q
}

func (a *authTest) backups(ck *http.Cookie) backupStatus {
	a.t.Helper()
	rec := a.get("/api/backups", ck)
	var s backupStatus
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &s) != nil {
		a.t.Fatalf("GET /api/backups = %d %s", rec.Code, rec.Body.String())
	}
	return s
}

func (a *authTest) backUpNow(ck *http.Cookie) backupStatus {
	a.t.Helper()
	rec := a.post("/api/backups/run", "{}", ck)
	var s backupStatus
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &s) != nil {
		a.t.Fatalf("POST /api/backups/run = %d %s", rec.Code, rec.Body.String())
	}
	return s
}

func TestBackupsOwnerOnly(t *testing.T) {
	a, _ := newBackupTest(t)
	owner := a.owner()
	editor := a.withRole("pooja@example.com", auth.RoleEditor)
	uploader := a.withRole("sameer@example.com", auth.RoleUploader)
	for _, c := range []struct {
		method, path string
	}{
		{http.MethodGet, "/api/backups"},
		{http.MethodPut, "/api/backups"},
		{http.MethodPost, "/api/backups/run"},
		{http.MethodGet, "/api/backups/latest"},
		{http.MethodGet, "/api/backups/files"},
		{http.MethodPost, "/api/backups/restore"},
	} {
		for who, ck := range map[string]*http.Cookie{"editor": editor, "uploader": uploader} {
			if rec := a.send(c.method, c.path, `{"on":false}`, ck); rec.Code != http.StatusForbidden {
				t.Errorf("%s %s as %s = %d", c.method, c.path, who, rec.Code)
			}
		}
		if rec := a.send(c.method, c.path, `{"on":false}`, nil); rec.Code != http.StatusUnauthorized {
			t.Errorf("%s %s signed out = %d", c.method, c.path, rec.Code)
		}
	}
	// Nothing was queued or changed by the refused requests.
	if s := a.backups(owner); !s.On || s.Running {
		t.Errorf("status after refused requests = %+v", s)
	}
}

func TestBackupsDisabledByEnv(t *testing.T) {
	a, q := newBackupTest(t, map[string]string{"BACKUPS_ENABLED": "false"})
	owner := a.owner()
	for _, c := range []struct{ method, path string }{
		{http.MethodGet, "/api/backups"},
		{http.MethodPut, "/api/backups"},
		{http.MethodPost, "/api/backups/run"},
		{http.MethodGet, "/api/backups/latest"},
		{http.MethodGet, "/api/backups/files"},
		{http.MethodPost, "/api/backups/restore"},
	} {
		if rec := a.send(c.method, c.path, `{"on":true}`, owner); rec.Code != http.StatusNotFound {
			t.Errorf("%s %s = %d, want 404", c.method, c.path, rec.Code)
		}
	}
	var cfg clientConfig
	if rec := a.get("/api/config", nil); json.Unmarshal(rec.Body.Bytes(), &cfg) != nil || cfg.Features.Backups {
		t.Errorf("config features = %+v", cfg.Features)
	}
	// The job never runs: a queued backup (from before the change) is left alone.
	a.exec(`INSERT INTO $schema.jobs (kind) VALUES ($1)`, jobBackupNow)
	q.RunDue(a.ctx)
	var attempts int
	a.mustScan(`SELECT attempts FROM $schema.jobs WHERE kind = $1`, []any{jobBackupNow}, &attempts)
	if attempts != 0 {
		t.Errorf("backup job ran %d times with BACKUPS_ENABLED=false", attempts)
	}
}

func TestBackupFailsWithoutStorage(t *testing.T) {
	a, q := newBackupTest(t)
	owner := a.owner()
	s := a.backups(owner)
	if !s.On || s.Running || s.LastBackupAt != nil || s.Error != "" {
		t.Fatalf("first status = %+v", s)
	}
	if s = a.backUpNow(owner); !s.Running {
		t.Fatalf("after Back up now = %+v", s)
	}
	q.RunDue(a.ctx)
	s = a.backups(owner)
	if s.Running || s.Error != msgBackupNoStorage || s.FailedAt == nil || s.LastBackupAt != nil {
		t.Fatalf("after a failed backup = %+v", s)
	}
	var n int
	var runAt time.Time
	a.mustScan(`SELECT count(*), max(run_at) FROM $schema.jobs WHERE kind = $1 AND failed_at IS NULL`, []any{jobBackupNow}, &n, &runAt)
	if n != 1 || !runAt.After(time.Now()) {
		t.Fatalf("retry: %d jobs, at %v", n, runAt)
	}

	// Back up now again: the waiting job runs now, no second job.
	a.backUpNow(owner)
	a.mustScan(`SELECT count(*), max(run_at) FROM $schema.jobs WHERE kind = $1`, []any{jobBackupNow}, &n, &runAt)
	if n != 1 || runAt.After(time.Now()) {
		t.Errorf("after a second click: %d jobs, at %v", n, runAt)
	}
	if rec := a.get("/api/backups/latest", owner); rec.Code != http.StatusConflict || errorOf(rec) != msgNoStorage {
		t.Errorf("latest without storage = %d %s", rec.Code, rec.Body.String())
	}
}

func TestNightlyBackupSchedule(t *testing.T) {
	a, q := newBackupTest(t)
	owner := a.owner()
	now := time.Now()
	q.Now = func() time.Time { return now }
	ctx, stop := context.WithCancel(a.ctx)
	done := make(chan error)
	go func() { done <- q.Run(ctx) }()
	// Run schedules first, then looks for due jobs.
	deadline := time.Now().Add(5 * time.Second)
	var n int
	for n == 0 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
		a.mustScan(`SELECT count(*) FROM $schema.jobs WHERE kind = $1`, []any{jobNightlyBackup}, &n)
	}
	stop()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	var runAt time.Time
	a.mustScan(`SELECT run_at FROM $schema.jobs WHERE kind = $1`, []any{jobNightlyBackup}, &runAt)
	if want := jobs.NextDaily(now, 2, 0); !runAt.Equal(want) {
		t.Fatalf("nightly backup at %v, want %v", runAt, want)
	}

	// Switched off on the card: at 2 AM nothing happens (not even a failure).
	if rec := a.send(http.MethodPut, "/api/backups", `{"on":false}`, owner); rec.Code != http.StatusOK {
		t.Fatalf("switch off = %d %s", rec.Code, rec.Body.String())
	}
	now = runAt.Add(time.Second)
	q.RunDue(a.ctx)
	if s := a.backups(owner); s.On || s.Error != "" || s.FailedAt != nil {
		t.Fatalf("off at 2 AM: %+v", s)
	}
	a.mustScan(`SELECT run_at FROM $schema.jobs WHERE kind = $1`, []any{jobNightlyBackup}, &runAt)
	if want := jobs.NextDaily(now, 2, 0); !runAt.Equal(want) {
		t.Errorf("next nightly at %v, want %v", runAt, want)
	}

	// On again: the next 2 AM tries (and, with no storage, says why).
	a.send(http.MethodPut, "/api/backups", `{"on":true}`, owner)
	now = runAt.Add(time.Second)
	q.RunDue(a.ctx)
	if s := a.backups(owner); !s.On || s.Error != msgBackupNoStorage {
		t.Errorf("on at 2 AM: %+v", s)
	}
}

// A real bucket: Back up now lands under the prefix, Download latest gives
// the same file, and the 15th backup deletes the oldest.
func TestBackupToBucket(t *testing.T) {
	s3 := testS3(t)
	prefix := "chuno-test/backup-" + a8()
	a, q := newBackupTest(t, map[string]string{
		"S3_ENDPOINT": s3.Endpoint, "S3_BUCKET": s3.Bucket, "S3_ACCESS_KEY_ID": s3.AccessKeyID,
		"S3_SECRET_ACCESS_KEY": s3.SecretAccessKey, "STORAGE_PREFIX": prefix,
	})
	owner := a.owner()
	if rec := a.get("/api/backups/latest", owner); rec.Code != http.StatusNotFound || errorOf(rec) != msgNoBackups {
		t.Errorf("latest before any backup = %d %s", rec.Code, rec.Body.String())
	}
	a.backUpNow(owner)
	q.RunDue(a.ctx)
	s := a.backups(owner)
	if s.Running || s.Error != "" || s.LastBackupAt == nil || s.LastBackupBytes == 0 {
		t.Fatalf("after a backup = %+v", s)
	}

	b, err := a.bucketOf()
	if err != nil {
		t.Fatal(err)
	}
	if b.Prefix != prefix {
		t.Fatalf("bucket prefix %q", b.Prefix)
	}
	objects, err := b.List(a.ctx, http.DefaultClient, backup.Folder)
	if err != nil || len(objects) != 1 || !backup.IsKey(objects[0].Key) || objects[0].Size != s.LastBackupBytes {
		t.Fatalf("bucket after one backup: %+v, %v (status %+v)", objects, err, s)
	}
	first := objects[0].Key

	// Download latest: a short-lived link straight to the bucket.
	rec := a.get("/api/backups/latest", owner)
	var dl backupDownload
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &dl) != nil {
		t.Fatalf("latest = %d %s", rec.Code, rec.Body.String())
	}
	if dl.FileName != backup.FileName(first) || dl.Bytes != s.LastBackupBytes ||
		!strings.HasPrefix(dl.URL, s3.Endpoint+"/"+s3.Bucket+"/"+prefix+"/backups/") || !strings.Contains(dl.URL, "X-Amz-Expires=300") {
		t.Errorf("download = %+v", dl)
	}
	res, err := http.Get(dl.URL) //nolint:gosec,noctx // test link
	if err != nil {
		t.Fatal(err)
	}
	file, _ := io.ReadAll(res.Body)
	_ = res.Body.Close()
	if res.StatusCode != http.StatusOK || int64(len(file)) != s.LastBackupBytes ||
		res.Header.Get("Content-Disposition") != `attachment; filename="`+dl.FileName+`"` {
		t.Fatalf("download: %d, %d bytes, %v", res.StatusCode, len(file), res.Header)
	}
	got, err := backup.Decode(bytes.NewReader(file))
	if err != nil {
		t.Fatal(err)
	}
	var users int
	for _, tb := range got.Tables {
		if tb.Name == "users" {
			users = len(tb.Rows)
		}
		if tb.Name == "goose_db_version" {
			t.Error("goose's table is in the backup")
		}
	}
	if users != 1 || got.SchemaVersion < 17 {
		t.Errorf("backup has %d users, schema version %d", users, got.SchemaVersion)
	}

	// 14 more make 15: the 15th deletes the oldest.
	for range 14 {
		time.Sleep(2 * time.Millisecond) // names have millisecond precision
		a.backUpNow(owner)
		q.RunDue(a.ctx)
	}
	objects, err = b.List(a.ctx, http.DefaultClient, backup.Folder)
	if err != nil {
		t.Fatal(err)
	}
	var keys []string
	for _, o := range objects {
		keys = append(keys, o.Key)
	}
	if len(keys) != backup.Keep || slices.Contains(keys, first) {
		t.Errorf("after 15 backups: %d kept, oldest kept: %v", len(keys), slices.Contains(keys, first))
	}
	if s := a.backups(owner); s.Error != "" {
		t.Errorf("status = %+v", s)
	}
	_, _ = b.DeleteFolder(a.ctx, http.DefaultClient, backup.Folder)
}
