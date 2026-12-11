package chuno

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/backup"
	"github.com/fateh999/chuno/internal/config"
)

func setupRestoreBody(code string, s3 config.S3Config, key string) string {
	b, _ := json.Marshal(setupRestoreRequest{ //nolint:gosec // G117: test credentials
		Code: code, Endpoint: s3.Endpoint, Bucket: s3.Bucket, AccessKeyID: s3.AccessKeyID, SecretAccessKey: s3.SecretAccessKey, Key: key,
	})
	return string(b)
}

// galleryWithPhoto makes a gallery with one photo whose copies are really
// in the bucket.
func (a *authTest) galleryWithPhoto(owner *http.Cookie, name string) string {
	a.t.Helper()
	g := a.createGallery(owner, galleryBody(name, nil))
	links := a.uploadLinks(owner, g.ID, linkBody(1, []int{400, 1600}, 440e3))
	for _, size := range []int{400, 1600} {
		req, _ := http.NewRequestWithContext(a.ctx, http.MethodPut, links[0].URLs[size], strings.NewReader("RIFF-"+name))
		req.Header.Set("Content-Type", "image/webp")
		res, err := http.DefaultClient.Do(req)
		if err != nil || res.StatusCode != http.StatusOK {
			a.t.Fatalf("PUT %d: %v %v", size, res, err)
		}
		_ = res.Body.Close()
	}
	if rec := a.post("/api/galleries/"+g.ID+"/photos", registerBody(true, reg(links[0].ID, "Haldi", "a.jpg")), owner); rec.Code != http.StatusOK {
		a.t.Fatalf("register = %d %s", rec.Code, rec.Body.String())
	}
	return g.ID
}

// photoOf loads the gallery's first thumbnail from the bucket.
func (a *authTest) photoOf(ck *http.Cookie, id string) string {
	a.t.Helper()
	page := a.galleryPage(ck, id)
	rec := a.get("/api/galleries/"+id+"/photos?function="+page.Functions[0].ID+"&offset=0", ck)
	var photos photosResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &photos) != nil || len(photos.Photos) != 1 {
		a.t.Fatalf("photos = %d %s", rec.Code, rec.Body.String())
	}
	res, err := http.Get(photos.Photos[0].URL) //nolint:gosec,noctx // test link
	if err != nil {
		a.t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	_ = res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return res.Status
	}
	return string(body)
}

// A new install with an empty database, the same bucket and a different
// SECRET_KEY restores the studio from the Setup screen: same galleries,
// same logins, photos load.
func TestSetupRestoreFreshInstall(t *testing.T) {
	s3 := testS3(t)
	prefix := "chuno-test/setup-restore-" + a8()

	// The old server: storage entered on the Storage page.
	old, q := newBackupTest(t, map[string]string{"STORAGE_PREFIX": prefix})
	owner := old.owner()
	if rec := old.post("/api/storage", saveBody("other", s3.Endpoint, s3.Bucket, s3.AccessKeyID, s3.SecretAccessKey), owner); rec.Code != http.StatusOK {
		t.Fatalf("save storage = %d %s", rec.Code, rec.Body.String())
	}
	bucket, err := old.bucketOf()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = bucket.DeleteFolder(old.ctx, http.DefaultClient, backup.Folder)
		_, _ = bucket.DeleteFolder(old.ctx, http.DefaultClient, "galleries")
	})
	gallery := old.galleryWithPhoto(owner, "Riya")
	old.withRole("pooja@example.com", auth.RoleEditor)
	old.backUpNow(owner)
	q.RunDue(old.ctx)

	// The new server: a fresh schema and another SECRET_KEY.
	fresh, _ := newBackupTest(t, map[string]string{"STORAGE_PREFIX": prefix, "SECRET_KEY": "another-secret-key-0123456789abcdef"})
	code := fresh.setup.String()
	for _, c := range []struct {
		body, msg, field string
		status           int
	}{
		{setupRestoreBody("", s3, ""), msgNoCode, "code", http.StatusBadRequest},
		{setupRestoreBody("WRONG-CODE-HERE", s3, ""), msgWrongCode, "code", http.StatusForbidden},
		{setupRestoreBody(code, config.S3Config{Endpoint: "not a url", Bucket: s3.Bucket, AccessKeyID: "k", SecretAccessKey: "s"}, ""), msgBadEndpoint, "endpoint", http.StatusBadRequest},
		{setupRestoreBody(code, config.S3Config{Endpoint: s3.Endpoint, Bucket: s3.Bucket, AccessKeyID: s3.AccessKeyID, SecretAccessKey: "wrong"}, ""), msgSetupBucket, "", http.StatusBadGateway},
	} {
		rec := fresh.post("/api/setup/backups", c.body, nil)
		var e apiError
		_ = json.Unmarshal(rec.Body.Bytes(), &e)
		if rec.Code != c.status || e.Error != c.msg || e.Field != c.field {
			t.Errorf("%s: %d %s", c.body, rec.Code, rec.Body.String())
		}
	}

	rec := fresh.post("/api/setup/backups", setupRestoreBody(code, s3, ""), nil)
	var found setupBackupsResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &found) != nil {
		t.Fatalf("setup backups = %d %s", rec.Code, rec.Body.String())
	}
	if found.Bucket != s3.Bucket || len(found.Backups) != 1 || found.Latest == nil ||
		*found.Latest != (backupSummary{StudioName: "Friend Studios", Galleries: 1, Members: 2}) {
		t.Fatalf("found = %+v %+v", found, found.Latest)
	}

	// An owner made at the same moment wins: the restore changes nothing.
	fresh.exec(`INSERT INTO $schema.users (name, email, password_hash, role) VALUES ('X', 'x@example.com', 'x', 'owner')`)
	if rec := fresh.post("/api/setup/restore", setupRestoreBody(code, s3, ""), nil); rec.Code != http.StatusConflict || errorOf(rec) != msgSetupDone {
		t.Fatalf("restore with an owner = %d %s", rec.Code, rec.Body.String())
	}
	var galleries int
	fresh.mustScan(`SELECT count(*) FROM $schema.galleries`, nil, &galleries)
	if galleries != 0 {
		t.Fatal("the refused restore restored")
	}
	// That retired the code; a new start makes a new one.
	fresh.exec(`DELETE FROM $schema.users`)
	if rec := fresh.post("/api/setup/restore", setupRestoreBody(code, s3, ""), nil); rec.Code != http.StatusConflict {
		t.Fatalf("used code = %d %s", rec.Code, rec.Body.String())
	}
	fresh.setup = auth.NewSetupCode()
	fresh.h = newRouter(fresh.cfg, Options{}, fresh.db, nil, quietLogger, fresh.setup)
	code = fresh.setup.String()

	if rec := fresh.post("/api/setup/restore", setupRestoreBody(code, s3, ""), nil); rec.Code != http.StatusOK {
		t.Fatalf("setup restore = %d %s", rec.Code, rec.Body.String())
	}
	if s := fresh.session(nil); s.SetupOpen || fresh.setup.Active() {
		t.Error("setup is still open after the restore")
	}
	// The same logins work; the photos load with the keys typed in.
	newOwner := sessionCookie(t, fresh.loginAs("owner@example.com", "a long password"))
	sessionCookie(t, fresh.loginAs("pooja@example.com", "a long password"))
	if got := fresh.photoOf(newOwner, gallery); got != "RIFF-Riya" {
		t.Errorf("photo after setup restore = %q", got)
	}
	if st := fresh.storage(newOwner); st.Connection == nil || st.Connection.Bucket != s3.Bucket {
		t.Errorf("storage after setup restore = %+v", st.Connection)
	}
	// Setup is over: neither can run again.
	for _, path := range []string{"/api/setup/backups", "/api/setup/restore"} {
		if rec := fresh.post(path, setupRestoreBody(code, s3, ""), nil); rec.Code != http.StatusConflict || errorOf(rec) != msgSetupDone {
			t.Errorf("%s after restore = %d %s", path, rec.Code, rec.Body.String())
		}
	}
}

// With S3_* set, the form needs only the setup code.
func TestSetupRestoreInstallStorage(t *testing.T) {
	s3 := testS3(t)
	env := map[string]string{
		"S3_ENDPOINT": s3.Endpoint, "S3_BUCKET": s3.Bucket, "S3_ACCESS_KEY_ID": s3.AccessKeyID,
		"S3_SECRET_ACCESS_KEY": s3.SecretAccessKey, "STORAGE_PREFIX": "chuno-test/setup-install-" + a8(),
	}
	old, q := newBackupTest(t, env)
	owner := old.owner()
	bucket := old.bucketOfEnv()
	t.Cleanup(func() {
		_, _ = bucket.DeleteFolder(old.ctx, http.DefaultClient, backup.Folder)
		_, _ = bucket.DeleteFolder(old.ctx, http.DefaultClient, "galleries")
	})
	gallery := old.galleryWithPhoto(owner, "Kabir")
	old.backUpNow(owner)
	q.RunDue(old.ctx)

	fresh, _ := newBackupTest(t, env)
	body := `{"code":"` + fresh.setup.String() + `"}`
	rec := fresh.post("/api/setup/backups", body, nil)
	var found setupBackupsResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &found) != nil || found.Bucket != "" || len(found.Backups) != 1 {
		t.Fatalf("setup backups = %d %s", rec.Code, rec.Body.String())
	}
	if rec := fresh.post("/api/setup/restore", body, nil); rec.Code != http.StatusOK {
		t.Fatalf("setup restore = %d %s", rec.Code, rec.Body.String())
	}
	ck := sessionCookie(t, fresh.loginAs("owner@example.com", "a long password"))
	if got := fresh.photoOf(ck, gallery); got != "RIFF-Kabir" {
		t.Errorf("photo = %q", got)
	}
}

// Setup restore is setup: gone once there is an owner, rate-limited, and
// off with SETUP_CODE_ENABLED or BACKUPS_ENABLED.
func TestSetupRestoreGates(t *testing.T) {
	a, _ := newBackupTest(t)
	code := a.setup.String()
	body := `{"code":"WRONG-CODE-HERE","endpoint":"http://127.0.0.1:1","bucket":"photos","accessKeyId":"k","secretAccessKey":"s"}`
	for i := range auth.LoginAttempts {
		if rec := a.post("/api/setup/backups", body, nil); rec.Code != http.StatusForbidden {
			t.Fatalf("try %d = %d %s", i, rec.Code, rec.Body.String())
		}
	}
	if rec := a.post("/api/setup/restore", strings.Replace(body, "WRONG-CODE-HERE", code, 1), nil); rec.Code != http.StatusTooManyRequests {
		t.Errorf("over the limit = %d %s", rec.Code, rec.Body.String())
	}
	// Setup and login share the count.
	if rec := a.post("/api/setup", setupBody(code), nil); rec.Code != http.StatusTooManyRequests {
		t.Errorf("setup over the limit = %d", rec.Code)
	}

	a.ip = "192.0.2.2:1234"
	a.owner()
	for _, path := range []string{"/api/setup/backups", "/api/setup/restore"} {
		if rec := a.post(path, strings.Replace(body, "WRONG-CODE-HERE", code, 1), nil); rec.Code != http.StatusConflict || errorOf(rec) != msgSetupDone {
			t.Errorf("%s with an owner = %d %s", path, rec.Code, rec.Body.String())
		}
	}

	for name, env := range map[string]map[string]string{
		"setup code off": {"SETUP_CODE_ENABLED": "false"},
		"backups off":    {"BACKUPS_ENABLED": "false"},
	} {
		h := newRouter(testConfig(t, env), Options{}, a.db, nil, quietLogger, auth.NewSetupCode())
		for _, path := range []string{"/api/setup/backups", "/api/setup/restore"} {
			if rec := postJSON(h, path, body, nil); rec.Code != http.StatusNotFound {
				t.Errorf("%s: %s = %d", name, path, rec.Code)
			}
		}
	}
}
