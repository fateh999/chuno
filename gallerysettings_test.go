package chuno

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/jobs"
	"github.com/fateh999/chuno/internal/storage"
)

// send is a request with any method.
func (a *authTest) send(method, path, body string, ck *http.Cookie) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.RemoteAddr = a.ip
	if ck != nil {
		req.AddCookie(ck)
	}
	rec := httptest.NewRecorder()
	a.h.ServeHTTP(rec, req)
	return rec
}

func settingsBody(change func(*settingsRequest)) string {
	req := settingsRequest{AlbumLimit: 300, AllowMaybe: true, ExpiryDays: 15, Watermark: true, Downloads: "off"}
	if change != nil {
		change(&req)
	}
	b, _ := json.Marshal(req)
	return string(b)
}

func (a *authTest) saveSettings(ck *http.Cookie, id, body string) galleryPage {
	a.t.Helper()
	rec := a.send(http.MethodPut, "/api/galleries/"+id+"/settings", body, ck)
	var p galleryPage
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &p) != nil {
		a.t.Fatalf("save settings = %d %s", rec.Code, rec.Body.String())
	}
	return p
}

var pinPattern = regexp.MustCompile(`^[0-9]{4}$`)

func TestGallerySettings(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	uploader := a.withRole("sameer@example.com", auth.RoleUploader)
	g := a.createGallery(owner, galleryBody("Riya & Kabir", nil))
	if p := a.galleryPage(owner, g.ID); p.PIN || p.PINCode != "" || !p.AllowMaybe {
		t.Errorf("new gallery: pin %v %q, allowMaybe %v", p.PIN, p.PINCode, p.AllowMaybe)
	}

	p := a.saveSettings(owner, g.ID, settingsBody(func(r *settingsRequest) {
		r.AlbumLimit, r.AllowMaybe, r.ExpiryDays, r.PIN = 200, false, 10, true
		r.Watermark, r.FullQuality, r.Downloads = false, true, "picks"
	}))
	if p.AlbumLimit != 200 || p.AllowMaybe || p.ExpiryDays != 10 || !p.PIN || p.Watermark || !p.FullQuality || p.Downloads != "picks" {
		t.Errorf("saved = %+v", p.gallery)
	}
	if !pinPattern.MatchString(p.PINCode) {
		t.Errorf("pin code = %q", p.PINCode)
	}
	code := p.PINCode

	// Turning the PIN off and on again keeps the code.
	if off := a.saveSettings(owner, g.ID, settingsBody(nil)); off.PIN || off.PINCode != code {
		t.Errorf("pin off: %v %q, want code %q kept", off.PIN, off.PINCode, code)
	}
	if on := a.saveSettings(owner, g.ID, settingsBody(func(r *settingsRequest) { r.PIN = true })); !on.PIN || on.PINCode != code {
		t.Errorf("pin on again: %v %q, want %q", on.PIN, on.PINCode, code)
	}
	// New PIN makes another code and keeps the rest.
	var fresh galleryPage
	for range 5 { // one in 10,000 is the same code
		if fresh = a.changeGallery(owner, g.ID, "pin"); fresh.PINCode != code {
			break
		}
	}
	if fresh.PINCode == code || !pinPattern.MatchString(fresh.PINCode) || !fresh.PIN || fresh.AlbumLimit != 300 {
		t.Errorf("new pin = %q (was %q), %+v", fresh.PINCode, code, fresh.gallery)
	}
	// Galleries made with the PIN on have a code from the start.
	withPIN := a.createGallery(owner, galleryBody("Sana & Arjun", func(r *galleryRequest) { r.PIN = true }))
	if wp := a.galleryPage(owner, withPIN.ID); !pinPattern.MatchString(wp.PINCode) {
		t.Errorf("created with pin: code %q", wp.PINCode)
	}

	for _, tt := range []struct {
		change func(*settingsRequest)
		field  string
	}{
		{func(r *settingsRequest) { r.AlbumLimit = 0 }, "albumLimit"},
		{func(r *settingsRequest) { r.ExpiryDays = 366 }, "expiryDays"},
		{func(r *settingsRequest) { r.Downloads = "everything" }, "downloads"},
	} {
		rec := a.send(http.MethodPut, "/api/galleries/"+g.ID+"/settings", settingsBody(tt.change), owner)
		var e apiError
		_ = json.Unmarshal(rec.Body.Bytes(), &e)
		if rec.Code != http.StatusBadRequest || e.Field != tt.field {
			t.Errorf("bad %s = %d %s", tt.field, rec.Code, rec.Body.String())
		}
	}

	// Shared 20 days ago: a 10-day link would already be closed; 30 is fine.
	a.addPhotos(uploader, g.ID, "Haldi", "DSC_1.JPG")
	a.changeGallery(owner, g.ID, "share")
	a.exec(`UPDATE $schema.galleries SET first_shared_at = now() - interval '20 days' WHERE id = $1`, g.ID)
	rec := a.send(http.MethodPut, "/api/galleries/"+g.ID+"/settings", settingsBody(func(r *settingsRequest) { r.ExpiryDays = 10 }), owner)
	if rec.Code != http.StatusBadRequest || errorOf(rec) != msgExpiryPast {
		t.Errorf("expiry in the past = %d %s", rec.Code, rec.Body.String())
	}
	if s := a.saveSettings(owner, g.ID, settingsBody(func(r *settingsRequest) { r.ExpiryDays = 30 })); s.State != stateNotStarted {
		t.Errorf("30 days = %s", s.State)
	}
	// Extending can go past the form's 365 days; saving keeps it.
	a.exec(`UPDATE $schema.galleries SET expiry_days = 400 WHERE id = $1`, g.ID)
	a.saveSettings(owner, g.ID, settingsBody(func(r *settingsRequest) { r.ExpiryDays = 400 }))

	// Only people who manage galleries change them.
	for _, req := range [][2]string{
		{http.MethodPut, "/settings"}, {http.MethodPost, "/pin"}, {http.MethodPost, "/close"}, {http.MethodDelete, ""},
	} {
		if rec := a.send(req[0], "/api/galleries/"+g.ID+req[1], settingsBody(nil), uploader); rec.Code != http.StatusForbidden {
			t.Errorf("uploader %s %s = %d", req[0], req[1], rec.Code)
		}
	}

	// Close: picks stay, the gallery can't be changed, closing again is fine.
	if c := a.changeGallery(owner, g.ID, "close"); c.Status != statusClosed || c.State != stateClosed {
		t.Errorf("closed = %s %s", c.Status, c.State)
	}
	if c := a.changeGallery(owner, g.ID, "close"); c.Status != statusClosed {
		t.Errorf("closed again = %s", c.Status)
	}
	if rec := a.send(http.MethodPut, "/api/galleries/"+g.ID+"/settings", settingsBody(nil), owner); rec.Code != http.StatusConflict {
		t.Errorf("settings on closed = %d", rec.Code)
	}
}

func TestDeleteGalleryHidesIt(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	g := a.createGallery(owner, galleryBody("Riya & Kabir", nil))
	kept := a.createGallery(owner, galleryBody("Sana & Arjun", nil))

	if rec := a.send(http.MethodDelete, "/api/galleries/"+g.ID, "", owner); rec.Code != http.StatusNoContent {
		t.Fatalf("delete = %d %s", rec.Code, rec.Body.String())
	}
	if rec := a.get("/api/galleries/"+g.ID, owner); rec.Code != http.StatusNotFound {
		t.Errorf("get deleted = %d", rec.Code)
	}
	if rec := a.send(http.MethodDelete, "/api/galleries/"+g.ID, "", owner); rec.Code != http.StatusNotFound {
		t.Errorf("delete again = %d", rec.Code)
	}
	list := a.galleries(owner)
	if len(list.Galleries) != 1 || list.Galleries[0].ID != kept.ID || list.Counts.Active != 1 {
		t.Errorf("list = %+v", list)
	}
	// One job now, one after every upload link has run out. "Now" allows a
	// minute: run_at comes from this machine's clock, now() from the
	// database's, and a local database's clock can lag (as in #78).
	var now, later int
	a.mustScan(`SELECT count(*) FILTER (WHERE run_at <= now() + interval '1 minute'), count(*) FILTER (WHERE run_at > now() + interval '15 minutes')
		FROM $schema.jobs WHERE kind = $1 AND payload->>'galleryId' = $2`, []any{jobDeleteGallery, g.ID}, &now, &later)
	if now != 1 || later != 1 {
		t.Errorf("jobs now %d, later %d", now, later)
	}
}

// TestDeleteGalleryFromBucket runs the delete job against a real bucket:
// the gallery's files go, another gallery's stay, then the row goes.
func TestDeleteGalleryFromBucket(t *testing.T) {
	s3 := testS3(t)
	a := newAuthTest(t, map[string]string{
		"S3_ENDPOINT": s3.Endpoint, "S3_BUCKET": s3.Bucket, "S3_ACCESS_KEY_ID": s3.AccessKeyID,
		"S3_SECRET_ACCESS_KEY": s3.SecretAccessKey, "STORAGE_PREFIX": "chuno-test/delete-" + a8(),
	})
	owner := a.owner()
	g := a.createGallery(owner, galleryBody("Riya & Kabir", nil))
	other := a.createGallery(owner, galleryBody("Sana & Arjun", nil))
	b, err := a.bucketOf()
	if err != nil {
		t.Fatal(err)
	}
	gone, kept := a.uploadCopies(owner, g.ID), a.uploadCopies(owner, other.ID)
	if rec := a.send(http.MethodDelete, "/api/galleries/"+g.ID, "", owner); rec.Code != http.StatusNoContent {
		t.Fatalf("delete = %d", rec.Code)
	}

	api := &galleriesAPI{storageAPI: newStorageAPI(newAuthAPI(a.cfg, a.db, a.setup, quietLogger), nil)}
	q := jobs.New(a.pool, []string{a.schema}, quietLogger)
	api.jobs(q)
	q.RunDue(a.ctx)

	for _, k := range gone {
		if code := a.objectStatus(b, k); code != http.StatusNotFound {
			t.Errorf("%s after delete = %d", k, code)
		}
	}
	for _, k := range kept {
		if code := a.objectStatus(b, k); code != http.StatusOK {
			t.Errorf("other gallery's %s = %d", k, code)
		}
	}
	var rows, photos, left int
	a.mustScan(`SELECT (SELECT count(*) FROM $schema.galleries WHERE id = $1),
		(SELECT count(*) FROM $schema.photos WHERE gallery_id = $1),
		(SELECT count(*) FROM $schema.jobs)`, []any{g.ID}, &rows, &photos, &left)
	if rows != 0 || photos != 0 || left != 1 {
		t.Errorf("after the job: %d gallery rows, %d photos, %d jobs left", rows, photos, left)
	}

	// The second run, after uploads that were still going, finds nothing
	// more and finishes even though the row is gone.
	q.Now = func() time.Time { return time.Now().Add(deleteSweepAfter + time.Minute) }
	q.RunDue(a.ctx)
	a.mustScan(`SELECT count(*) FROM $schema.jobs`, nil, &left)
	if left != 0 {
		t.Errorf("%d jobs left after the sweep", left)
	}
	for _, k := range kept {
		if code := a.objectStatus(b, k); code != http.StatusOK {
			t.Errorf("other gallery's %s after sweep = %d", k, code)
		}
	}
}

// uploadCopies puts two photos' copies in the gallery's bucket, as the
// upload page would, registers them in "Haldi" and returns their keys.
func (a *authTest) uploadCopies(owner *http.Cookie, galleryID string) []string {
	a.t.Helper()
	links := a.uploadLinks(owner, galleryID, linkBody(2, []int{400, 1600}, 20))
	var keys []string
	var regs []photoRegistration
	for _, l := range links {
		for _, size := range []int{400, 1600} {
			req, _ := http.NewRequestWithContext(a.ctx, http.MethodPut, l.URLs[size], bytes.NewReader([]byte("x")))
			req.Header.Set("Content-Type", "image/webp")
			res, err := http.DefaultClient.Do(req)
			if err != nil || res.StatusCode != http.StatusOK {
				a.t.Fatalf("PUT = %v %v", res, err)
			}
			_ = res.Body.Close()
			keys = append(keys, photoKey(galleryID, l.ID, size, "webp"))
		}
		regs = append(regs, reg(l.ID, "Haldi", l.ID+".jpg"))
	}
	if rec := a.post("/api/galleries/"+galleryID+"/photos", registerBody(true, regs...), owner); rec.Code != http.StatusOK {
		a.t.Fatalf("register = %d %s", rec.Code, rec.Body.String())
	}
	return keys
}

// objectStatus is the HTTP status of a signed GET of key in b: 200 while
// the file is there, 404 once it is gone.
func (a *authTest) objectStatus(b *storage.Bucket, key string) int {
	a.t.Helper()
	link, err := b.PresignGet(a.ctx, key, time.Now())
	if err != nil {
		a.t.Fatal(err)
	}
	res, err := http.Get(link) //nolint:gosec,noctx // test link
	if err != nil {
		a.t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, res.Body)
	_ = res.Body.Close()
	return res.StatusCode
}

// a8 is a short random name, so test runs don't share bucket folders.
func a8() string { return newPhotoID().String()[:8] }
