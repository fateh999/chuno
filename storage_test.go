package chuno

import (
	"bytes"
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/config"
)

func (a *authTest) storage(ck *http.Cookie) storageStatus {
	a.t.Helper()
	rec := a.get("/api/storage", ck)
	var s storageStatus
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &s) != nil {
		a.t.Fatalf("GET /api/storage = %d %s", rec.Code, rec.Body.String())
	}
	return s
}

func (a *authTest) storageRows() (all, current int) {
	a.t.Helper()
	err := a.pool.QueryRow(a.ctx, "SELECT count(*), count(*) FILTER (WHERE retired_at IS NULL) FROM "+
		pgx.Identifier{a.schema, "storage_configs"}.Sanitize()).Scan(&all, &current)
	if err != nil {
		a.t.Fatal(err)
	}
	return all, current
}

// testS3 is a real bucket from TEST_S3_*, or skips the test.
func testS3(t *testing.T) config.S3Config {
	t.Helper()
	s := config.S3Config{
		Endpoint: os.Getenv("TEST_S3_ENDPOINT"), Bucket: os.Getenv("TEST_S3_BUCKET"),
		AccessKeyID: os.Getenv("TEST_S3_ACCESS_KEY_ID"), SecretAccessKey: os.Getenv("TEST_S3_SECRET_ACCESS_KEY"),
	}
	if s.Endpoint == "" {
		t.Skip("TEST_S3_ENDPOINT not set; skipping bucket test")
	}
	return s
}

func saveBody(provider, endpoint, bucket, key, secret string) string {
	b, _ := json.Marshal(storageSaveRequest{Provider: provider, Endpoint: endpoint, Bucket: bucket, AccessKeyID: key, SecretAccessKey: secret}) //nolint:gosec // G117: test credentials
	return string(b)
}

func TestStorageNotConnected(t *testing.T) {
	a := newAuthTest(t, map[string]string{"MAX_STORAGE_GB": "50"})
	owner := a.owner()
	s := a.storage(owner)
	if s.Connection != nil || !s.Editable || s.LimitGB != 50 || s.Usage != (storageUsage{}) {
		t.Errorf("status = %+v", s)
	}
	if a.session(owner).Checklist.StorageReady {
		t.Error("checklist: storage ready with none connected")
	}
	if rec := a.post("/api/storage/test", `{}`, owner); rec.Code != http.StatusConflict || errorOf(rec) != msgNoStorage {
		t.Errorf("test with no storage: %d %s", rec.Code, rec.Body.String())
	}

	// Only the owner.
	editor := a.withRole("pooja@example.com", auth.RoleEditor)
	for _, path := range []string{"/api/storage/test", "/api/storage"} {
		if rec := a.post(path, `{}`, editor); rec.Code != http.StatusForbidden {
			t.Errorf("editor POST %s = %d", path, rec.Code)
		}
	}
	if rec := a.get("/api/storage", editor); rec.Code != http.StatusForbidden || errorOf(rec) != "Only the studio owner can do that." {
		t.Errorf("editor GET = %d %q", rec.Code, errorOf(rec))
	}
	if rec := a.get("/api/storage", nil); rec.Code != http.StatusUnauthorized {
		t.Errorf("signed out GET = %d", rec.Code)
	}

	// The form is checked before anything is sent anywhere.
	bad := []struct{ body, field, msg string }{
		{saveBody("gcs", "https://s3.example.com", "photos", "k", "s"), "provider", msgPickProvider},
		{saveBody("other", "s3.example.com", "photos", "k", "s"), "endpoint", msgBadEndpoint},
		{saveBody("r2", "https://a.r2.cloudflarestorage.com/photos", "photos", "k", "s"), "endpoint", msgBadEndpoint},
		{saveBody("other", "https://s3.example.com", "My Photos", "k", "s"), "bucket", msgBadBucket},
		{saveBody("other", "https://s3.example.com", "photos", " ", "s"), "accessKeyId", msgNoAccessKey},
		{saveBody("other", "https://s3.example.com", "photos", "k", ""), "secretAccessKey", msgNoSecretKey},
	}
	for _, tt := range bad {
		rec := a.post("/api/storage", tt.body, owner)
		var e apiError
		_ = json.Unmarshal(rec.Body.Bytes(), &e)
		if rec.Code != http.StatusBadRequest || e.Field != tt.field || e.Error != tt.msg {
			t.Errorf("%s: %d %s", tt.body, rec.Code, rec.Body.String())
		}
	}
	// A dead address fails the test and stores nothing.
	rec := a.post("/api/storage", saveBody("other", "http://127.0.0.1:1", "photos", "k", "s"), owner)
	if rec.Code != http.StatusUnprocessableEntity || errorOf(rec) != msgTestUnreachable {
		t.Errorf("dead endpoint: %d %s", rec.Code, rec.Body.String())
	}
	if all, _ := a.storageRows(); all != 0 {
		t.Errorf("%d rows stored after a failed test", all)
	}
}

func TestStorageSaveAndTest(t *testing.T) {
	s3 := testS3(t)
	a := newAuthTest(t)
	owner := a.owner()

	// Wrong keys: every step fails and nothing is saved.
	rec := a.post("/api/storage", saveBody("other", s3.Endpoint, s3.Bucket, s3.AccessKeyID, "wrong-secret"), owner)
	var failed storageSaveError
	_ = json.Unmarshal(rec.Body.Bytes(), &failed)
	if rec.Code != http.StatusUnprocessableEntity || failed.Error != msgTestDenied || failed.Test == nil || failed.Test.Write || failed.Test.Read || failed.Test.Delete {
		t.Fatalf("wrong keys: %d %s", rec.Code, rec.Body.String())
	}

	rec = a.post("/api/storage", saveBody("other", s3.Endpoint+"/", s3.Bucket, s3.AccessKeyID, s3.SecretAccessKey), owner)
	var s storageStatus
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &s) != nil {
		t.Fatalf("save: %d %s", rec.Code, rec.Body.String())
	}
	c := s.Connection
	if c == nil || c.Source != sourceApp || c.Provider != "other" || c.Bucket != s3.Bucket || c.Endpoint != s3.Endpoint ||
		c.Test == nil || !c.Test.Write || !c.Test.Read || !c.Test.Delete || c.Failure != "" || c.TestedAt == nil {
		t.Fatalf("saved = %+v", c)
	}
	if strings.Contains(rec.Body.String(), s3.SecretAccessKey) || strings.Contains(a.get("/api/storage", owner).Body.String(), s3.SecretAccessKey) {
		t.Error("the secret key was sent back")
	}
	var sealed []byte
	if err := a.pool.QueryRow(a.ctx, "SELECT secret_key_enc FROM "+pgx.Identifier{a.schema, "storage_configs"}.Sanitize()).Scan(&sealed); err != nil {
		t.Fatal(err)
	}
	if len(sealed) == 0 || bytes.Contains(sealed, []byte(s3.SecretAccessKey)) {
		t.Error("secret key stored in the clear")
	}
	if !a.session(owner).Checklist.StorageReady {
		t.Error("checklist: storage not ready after connecting")
	}
	if rec := a.post("/api/storage/test", `{}`, owner); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"failure":""`) {
		t.Errorf("test: %d %s", rec.Code, rec.Body.String())
	}

	// New keys for the same bucket update the same connection.
	if rec := a.post("/api/storage", saveBody("other", s3.Endpoint, s3.Bucket, s3.AccessKeyID, s3.SecretAccessKey), owner); rec.Code != http.StatusOK {
		t.Fatalf("save again: %d %s", rec.Code, rec.Body.String())
	}
	if all, cur := a.storageRows(); all != 1 || cur != 1 {
		t.Errorf("same bucket: %d rows, %d current; want 1, 1", all, cur)
	}

	// The bucket goes away: the card shows what failed and since when.
	a.exec("UPDATE $schema.storage_configs SET bucket = 'chuno-gone-bucket'")
	first := a.testStorage(owner)
	if first.Failure != "no_bucket" || first.FailingSince == nil || first.Test.Write {
		t.Fatalf("after the bucket went: %+v", first)
	}
	again := a.testStorage(owner)
	if !again.FailingSince.Equal(*first.FailingSince) || !again.TestedAt.After(*first.TestedAt) {
		t.Errorf("failing since moved: %v → %v", first.FailingSince, again.FailingSince)
	}
	if a.session(owner).Checklist.StorageReady {
		t.Error("checklist: storage ready while failing")
	}
	// Keys that no longer decrypt (SECRET_KEY changed) ask for new keys.
	a.exec("UPDATE $schema.storage_configs SET bucket = $1, secret_key_enc = '\\x01'::bytea", s3.Bucket)
	if c := a.testStorage(owner); c.Failure != "keys_unreadable" {
		t.Errorf("unreadable keys: %+v", c)
	}
	// Another bucket becomes the storage for new galleries; the old one stays.
	a.exec("UPDATE $schema.storage_configs SET bucket = 'chuno-old-bucket'")
	if rec := a.post("/api/storage", saveBody("other", s3.Endpoint, s3.Bucket, s3.AccessKeyID, s3.SecretAccessKey), owner); rec.Code != http.StatusOK {
		t.Fatalf("change bucket: %d %s", rec.Code, rec.Body.String())
	}
	if all, cur := a.storageRows(); all != 2 || cur != 1 {
		t.Errorf("new bucket: %d rows, %d current; want 2, 1", all, cur)
	}
}

func (a *authTest) testStorage(ck *http.Cookie) *storageConnection {
	a.t.Helper()
	rec := a.post("/api/storage/test", `{}`, ck)
	var s storageStatus
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &s) != nil || s.Connection == nil {
		a.t.Fatalf("POST /api/storage/test = %d %s", rec.Code, rec.Body.String())
	}
	return s.Connection
}

func TestStorageFromInstall(t *testing.T) {
	env := map[string]string{
		"S3_ENDPOINT": "https://acct.r2.cloudflarestorage.com", "S3_BUCKET": "studio-photos",
		"S3_ACCESS_KEY_ID": "install-key", "S3_SECRET_ACCESS_KEY": "install-secret", "STORAGE_PREFIX": "studio-a",
		"STORAGE_SETTINGS_EDITABLE": "false",
	}
	a := newAuthTest(t, env)
	owner := a.owner()
	if !a.session(owner).Checklist.StorageReady {
		t.Error("checklist: install storage not ready")
	}
	for range 2 {
		rec := a.get("/api/storage", owner)
		if strings.Contains(rec.Body.String(), "studio-photos") || strings.Contains(rec.Body.String(), "install-") {
			t.Errorf("install storage details sent: %s", rec.Body.String())
		}
	}
	s := a.storage(owner)
	if s.Connection == nil || s.Connection.Source != sourceInstall || s.Editable || s.Connection.Test != nil {
		t.Errorf("install status = %+v", s)
	}
	var provider, region, prefix string
	if err := a.pool.QueryRow(a.ctx, "SELECT provider, region, prefix FROM "+pgx.Identifier{a.schema, "storage_configs"}.Sanitize()).Scan(&provider, &region, &prefix); err != nil {
		t.Fatal(err)
	}
	if provider != "r2" || region != "auto" || prefix != "studio-a" {
		t.Errorf("install row = %s %s %s", provider, region, prefix)
	}
	if all, cur := a.storageRows(); all != 1 || cur != 1 {
		t.Errorf("%d rows, %d current; want 1, 1", all, cur)
	}
	// STORAGE_SETTINGS_EDITABLE=false: the owner can't connect another.
	if rec := a.post("/api/storage", saveBody("other", "https://s3.example.com", "photos", "k", "s"), owner); rec.Code != http.StatusForbidden || errorOf(rec) != msgStorageLocked {
		t.Errorf("save while locked: %d %s", rec.Code, rec.Body.String())
	}

	// The variables now point at another bucket: a new row, the old one kept.
	env["S3_BUCKET"] = "studio-photos-2"
	b := newAuthTestRouter(a, env)
	if s := a.storageWith(b, owner); s.Connection == nil || s.Connection.Source != sourceInstall {
		t.Errorf("after the change: %+v", s)
	}
	if all, cur := a.storageRows(); all != 2 || cur != 1 {
		t.Errorf("after the change: %d rows, %d current; want 2, 1", all, cur)
	}
	// And removed: nothing is connected.
	b = newAuthTestRouter(a, map[string]string{})
	if s := a.storageWith(b, owner); s.Connection != nil {
		t.Errorf("after removing the variables: %+v", s.Connection)
	}
}

// newAuthTestRouter is another router on a's database with other settings.
func newAuthTestRouter(a *authTest, env map[string]string) http.Handler {
	overrides := map[string]string{"DATABASE_URL": a.cfg.DatabaseURL, "DB_SCHEMA": a.schema}
	for k, v := range env {
		overrides[k] = v
	}
	return newRouter(testConfig(a.t, overrides), Options{}, a.db, nil, quietLogger, a.setup)
}

func (a *authTest) storageWith(h http.Handler, ck *http.Cookie) storageStatus {
	a.t.Helper()
	old := a.h
	a.h = h
	defer func() { a.h = old }()
	return a.storage(ck)
}

func TestInstallStorageTest(t *testing.T) {
	s3 := testS3(t)
	a := newAuthTest(t, map[string]string{
		"S3_ENDPOINT": s3.Endpoint, "S3_BUCKET": s3.Bucket, "S3_ACCESS_KEY_ID": s3.AccessKeyID,
		"S3_SECRET_ACCESS_KEY": s3.SecretAccessKey, "STORAGE_PREFIX": "chuno-test/install",
	})
	owner := a.owner()
	if c := a.testStorage(owner); c.Source != sourceInstall || c.Failure != "" || c.Test == nil || !c.Test.Write || !c.Test.Read || !c.Test.Delete {
		t.Errorf("install test = %+v", c)
	}
}
