package chuno

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/fateh999/chuno/internal/backup"
	"github.com/fateh999/chuno/internal/storage"
	"github.com/fateh999/chuno/migrations"
)

func restoreBody(key, confirm string) string {
	b, _ := json.Marshal(restoreRequest{Key: key, Confirm: confirm})
	return string(b)
}

func (a *authTest) backupFiles(ck *http.Cookie) []backupFile {
	a.t.Helper()
	rec := a.get("/api/backups/files", ck)
	var body struct{ Backups []backupFile }
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &body) != nil {
		a.t.Fatalf("GET /api/backups/files = %d %s", rec.Code, rec.Body.String())
	}
	return body.Backups
}

// putBackup writes b to the bucket at key, as a backup file.
func putBackup(t *testing.T, bucket *storage.Bucket, key string, b *backup.Backup) {
	t.Helper()
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	if err := json.NewEncoder(zw).Encode(b); err != nil {
		t.Fatal(err)
	}
	_ = zw.Close()
	if err := bucket.Upload(t.Context(), http.DefaultClient, key, backup.ContentType, bytes.NewReader(buf.Bytes()), int64(buf.Len())); err != nil {
		t.Fatal(err)
	}
}

// readBackup reads key from the bucket.
func readBackup(t *testing.T, bucket *storage.Bucket, key string) *backup.Backup {
	t.Helper()
	body, err := bucket.Open(t.Context(), http.DefaultClient, key, backup.MaxSize)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = body.Close() }()
	b, err := backup.Decode(body)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestRestoreChecksTheRequest(t *testing.T) {
	a, _ := newBackupTest(t)
	owner := a.owner()
	key := backup.Key(time.Now())
	for _, c := range []struct {
		body, msg string
		code      int
	}{
		{restoreBody(key, "restore"), msgTypeRestore, http.StatusBadRequest},
		{restoreBody(key, ""), msgTypeRestore, http.StatusBadRequest},
		{restoreBody("backups/../galleries/x.json.gz", "RESTORE"), msgPickBackup, http.StatusBadRequest},
		{restoreBody("other/chuno-backup-20261210T203000.123Z.json.gz", "RESTORE"), msgPickBackup, http.StatusBadRequest},
		{restoreBody(key, "RESTORE"), msgNoStorage, http.StatusConflict},
	} {
		if rec := a.post("/api/backups/restore", c.body, owner); rec.Code != c.code || errorOf(rec) != c.msg {
			t.Errorf("%s: %d %s", c.body, rec.Code, rec.Body.String())
		}
	}
	if !a.signedIn(owner) {
		t.Error("a refused restore logged the owner out")
	}
}

// A real bucket: a deleted gallery comes back with its photos, a backup of
// now is saved first, and everyone is logged out.
func TestRestoreFromBucket(t *testing.T) {
	s3 := testS3(t)
	prefix := "chuno-test/restore-" + a8()
	a, q := newBackupTest(t, map[string]string{
		"S3_ENDPOINT": s3.Endpoint, "S3_BUCKET": s3.Bucket, "S3_ACCESS_KEY_ID": s3.AccessKeyID,
		"S3_SECRET_ACCESS_KEY": s3.SecretAccessKey, "STORAGE_PREFIX": prefix,
	})
	owner := a.owner()
	editor := a.withRole("pooja@example.com", "editor")
	bucket := a.bucketOfEnv()
	t.Cleanup(func() {
		_, _ = bucket.DeleteFolder(a.ctx, http.DefaultClient, backup.Folder)
		_, _ = bucket.DeleteFolder(a.ctx, http.DefaultClient, "galleries")
	})

	// A gallery with one photo in the bucket.
	g := a.createGallery(owner, galleryBody("Riya & Kabir", nil))
	links := a.uploadLinks(owner, g.ID, linkBody(1, []int{400, 1600}, 440e3))
	for _, size := range []int{400, 1600} {
		req, _ := http.NewRequestWithContext(a.ctx, http.MethodPut, links[0].URLs[size], strings.NewReader("RIFF-photo"))
		req.Header.Set("Content-Type", "image/webp")
		res, err := http.DefaultClient.Do(req)
		if err != nil || res.StatusCode != http.StatusOK {
			t.Fatalf("PUT %d: %v %v", size, res, err)
		}
		_ = res.Body.Close()
	}
	if rec := a.post("/api/galleries/"+g.ID+"/photos", registerBody(true, reg(links[0].ID, "Haldi", "a.jpg")), owner); rec.Code != http.StatusOK {
		t.Fatalf("register = %d %s", rec.Code, rec.Body.String())
	}

	a.backUpNow(owner)
	q.RunDue(a.ctx)
	files := a.backupFiles(owner)
	if len(files) != 1 || files[0].Bytes == 0 || time.Since(files[0].CreatedAt) > time.Minute {
		t.Fatalf("files = %+v", files)
	}
	good := files[0].Key

	// Deleted: hidden at once, and its delete jobs are queued (not run yet).
	if rec := a.send(http.MethodDelete, "/api/galleries/"+g.ID, "", owner); rec.Code != http.StatusNoContent {
		t.Fatalf("delete = %d %s", rec.Code, rec.Body.String())
	}
	if gs := a.galleries(owner); len(gs.Galleries) != 0 {
		t.Fatalf("galleries after delete = %+v", gs.Galleries)
	}

	// A backup from a newer Chuno is refused before anything happens, even
	// the backup of now.
	newer := readBackup(t, bucket, good)
	newer.SchemaVersion, newer.AppVersion = migrations.Latest()+1, "v9.0.0"
	newerKey := backup.Key(time.Now().Add(-time.Hour))
	putBackup(t, bucket, newerKey, newer)
	rec := a.post("/api/backups/restore", restoreBody(newerKey, "RESTORE"), owner)
	if rec.Code != http.StatusConflict || errorOf(rec) != "This backup was made by a newer version of Chuno Photos (v9.0.0). Update this server, then restore." {
		t.Errorf("newer = %d %s", rec.Code, rec.Body.String())
	}
	// A crafted file naming a table that isn't ours changes nothing.
	crafted := readBackup(t, bucket, good)
	crafted.Tables = append(crafted.Tables, backup.Table{Name: "pg_authid", Columns: []string{"rolname"}})
	craftedKey := backup.Key(time.Now().Add(-2 * time.Hour))
	putBackup(t, bucket, craftedKey, crafted)
	if rec := a.post("/api/backups/restore", restoreBody(craftedKey, "RESTORE"), owner); rec.Code != http.StatusUnprocessableEntity || errorOf(rec) != msgBackupInvalid {
		t.Errorf("crafted = %d %s", rec.Code, rec.Body.String())
	}
	if rec := a.post("/api/backups/restore", restoreBody(backup.Key(time.Now().Add(-48*time.Hour)), "RESTORE"), owner); rec.Code != http.StatusNotFound || errorOf(rec) != msgBackupGone {
		t.Errorf("missing = %d %s", rec.Code, rec.Body.String())
	}
	if !a.signedIn(owner) || !a.signedIn(editor) || len(a.galleries(owner).Galleries) != 0 {
		t.Fatal("a refused restore changed something")
	}
	before := len(a.backupFiles(owner))

	rec = a.post("/api/backups/restore", restoreBody(good, "RESTORE"), owner)
	if rec.Code != http.StatusOK {
		t.Fatalf("restore = %d %s", rec.Code, rec.Body.String())
	}
	cleared := false
	for _, c := range rec.Result().Cookies() {
		cleared = cleared || (c.Name == "chuno_session" && c.MaxAge < 0)
	}
	if !cleared {
		t.Error("the restore didn't clear the owner's cookie")
	}
	// Everyone is logged out; the old password still works.
	if a.signedIn(owner) || a.signedIn(editor) {
		t.Error("still signed in after the restore")
	}
	owner = sessionCookie(t, a.loginAs("owner@example.com", "a long password"))

	// The gallery is back, with its photo straight from the bucket.
	gs := a.galleries(owner)
	if len(gs.Galleries) != 1 || gs.Galleries[0].ID != g.ID {
		t.Fatalf("galleries after restore = %+v", gs.Galleries)
	}
	page := a.galleryPage(owner, g.ID)
	rec = a.get("/api/galleries/"+g.ID+"/photos?function="+page.Functions[0].ID+"&offset=0", owner)
	var photos photosResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &photos) != nil || len(photos.Photos) != 1 {
		t.Fatalf("photos = %d %s", rec.Code, rec.Body.String())
	}
	res, err := http.Get(photos.Photos[0].URL) //nolint:gosec,noctx // test link
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	_ = res.Body.Close()
	if res.StatusCode != http.StatusOK || string(body) != "RIFF-photo" {
		t.Errorf("photo after restore = %d %q", res.StatusCode, body)
	}

	// The delete jobs from after the backup are gone, so the gallery stays.
	var deletes int
	a.mustScan(`SELECT count(*) FROM $schema.jobs WHERE kind = $1`, []any{jobDeleteGallery}, &deletes)
	if deletes != 0 {
		t.Errorf("%d delete jobs after restore", deletes)
	}
	// A backup of just before the restore is in the bucket, and on the card.
	after := a.backupFiles(owner)
	s := a.backups(owner)
	if len(after) != before+1 || s.LastBackupAt == nil || !s.LastBackupAt.Truncate(time.Millisecond).Equal(after[0].CreatedAt) || s.LastBackupBytes != after[0].Bytes {
		t.Errorf("after restore: %d files (was %d), newest %+v, card %+v", len(after), before, after[0], s)
	}
	if b := readBackup(t, bucket, after[0].Key); len(b.Tables) == 0 {
		t.Error("the backup of now is empty")
	}
}

// A fresh install pointed at an old bucket must not back up its empty
// studio over the real backups before it is restored.
func TestNightlyBackupSkipsStudioWithoutOwner(t *testing.T) {
	a, q := newBackupTest(t)
	a.exec(`INSERT INTO $schema.jobs (kind, unique_key, every_seconds, run_at) VALUES ($1, $1, 86400, now() - interval '1 minute')`, jobNightlyBackup)
	q.RunDue(a.ctx)
	var failure string
	var rescheduled int
	a.mustScan(`SELECT backup_error FROM $schema.studio_settings`, nil, &failure)
	a.mustScan(`SELECT count(*) FROM $schema.jobs WHERE kind = $1 AND run_at > now()`, []any{jobNightlyBackup}, &rescheduled)
	if failure != "" || rescheduled != 1 {
		t.Errorf("without an owner the nightly backup tried (%q), rescheduled %d", failure, rescheduled)
	}
}

// bucketOfEnv is the install's bucket from the S3_* settings.
func (a *authTest) bucketOfEnv() *storage.Bucket {
	env := a.cfg.S3
	p := storage.GuessProvider(env.Endpoint)
	return &storage.Bucket{
		Provider: p, Endpoint: env.Endpoint, Region: storage.RegionFor(p, env.Endpoint), Name: env.Bucket,
		Prefix: env.Prefix, AccessKeyID: env.AccessKeyID, SecretAccessKey: env.SecretAccessKey,
	}
}
