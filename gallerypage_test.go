package chuno

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/fateh999/chuno/internal/auth"
)

func TestNaturalCompare(t *testing.T) {
	want := []string{"DSC_1.jpg", "DSC_2.jpg", "dsc_2.JPG", "DSC_02b.jpg", "DSC_10.jpg", "DSC_100.jpg", "IMG 7.jpg", "IMG_7.jpg", "z"}
	got := slices.Clone(want)
	slices.Reverse(got)
	slices.SortFunc(got, naturalCompare)
	if !slices.Equal(got, want) {
		t.Errorf("sorted = %q\nwant     %q", got, want)
	}
	if naturalCompare("a", "a") != 0 || naturalCompare("a", "ab") >= 0 || naturalCompare("007", "7") == 0 {
		t.Error("ties and prefixes")
	}
}

func TestCopySize(t *testing.T) {
	tests := []struct{ w, h, size, ww, wh int }{
		{6000, 4000, 400, 400, 267},
		{4000, 6000, 400, 267, 400},
		{300, 200, 400, 300, 200},
		{10000, 10, 400, 400, 1},
	}
	for _, tt := range tests {
		if w, h := copySize(tt.w, tt.h, tt.size); w != tt.ww || h != tt.wh {
			t.Errorf("copySize(%d, %d, %d) = %d×%d, want %d×%d", tt.w, tt.h, tt.size, w, h, tt.ww, tt.wh)
		}
	}
}

// addPhotos registers photos in one function of a gallery, as the upload
// page would after uploading them.
func (a *authTest) addPhotos(ck *http.Cookie, galleryID, function string, names ...string) {
	a.t.Helper()
	for len(names) > 0 {
		batch := names[:min(maxUploadBatch, len(names))]
		names = names[len(batch):]
		links := a.uploadLinks(ck, galleryID, linkBody(len(batch), []int{400, 1600}, 440e3))
		var regs []photoRegistration
		for i, name := range batch {
			regs = append(regs, reg(links[i].ID, function, name))
		}
		if rec := a.post("/api/galleries/"+galleryID+"/photos", registerBody(len(names) == 0, regs...), ck); rec.Code != http.StatusOK {
			a.t.Fatalf("register = %d %s", rec.Code, rec.Body.String())
		}
	}
}

func (a *authTest) galleryPage(ck *http.Cookie, id string) galleryPage {
	a.t.Helper()
	rec := a.get("/api/galleries/"+id, ck)
	var p galleryPage
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &p) != nil {
		a.t.Fatalf("GET gallery = %d %s", rec.Code, rec.Body.String())
	}
	return p
}

func (a *authTest) changeGallery(ck *http.Cookie, id, action string) galleryPage {
	a.t.Helper()
	rec := a.post("/api/galleries/"+id+"/"+action, "", ck)
	var p galleryPage
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &p) != nil {
		a.t.Fatalf("%s = %d %s", action, rec.Code, rec.Body.String())
	}
	return p
}

var linkPattern = regexp.MustCompile(`^http://localhost:8080/s/[A-Za-z0-9_-]{22}$`)

func TestGalleryPageAndSharing(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	editor := a.withRole("pooja@example.com", auth.RoleEditor)
	uploader := a.withRole("sameer@example.com", auth.RoleUploader)
	g := a.createGallery(editor, galleryBody("Riya & Kabir", nil))
	other := a.createGallery(owner, galleryBody("Sana & Arjun", nil))

	// A draft with no photos can't be shared.
	if rec := a.post("/api/galleries/"+g.ID+"/share", "", editor); rec.Code != http.StatusConflict || errorOf(rec) != msgShareNoPhotos {
		t.Errorf("share empty = %d %s", rec.Code, rec.Body.String())
	}

	a.addPhotos(uploader, g.ID, "Wedding", "DSC_0101.JPG")
	a.addPhotos(uploader, g.ID, "Haldi", "DSC_10.JPG", "DSC_2.JPG", "dsc_1.jpg")

	p := a.galleryPage(editor, g.ID)
	fns := []string{}
	for _, f := range p.Functions {
		fns = append(fns, fmt.Sprintf("%s:%d", f.Name, f.Photos))
	}
	if strings.Join(fns, ",") != "Wedding:1,Haldi:3" || p.Photos != 4 || p.State != stateDraft || p.Devices != 0 {
		t.Errorf("page = %+v, functions %v", p.gallery, fns)
	}
	if !linkPattern.MatchString(p.Link) {
		t.Errorf("link = %q", p.Link)
	}
	if o := a.galleryPage(owner, other.ID); o.Link == p.Link || !linkPattern.MatchString(o.Link) {
		t.Errorf("links not unique: %q %q", o.Link, p.Link)
	}
	// Uploaders see the gallery but not its link, and can't share it.
	if up := a.galleryPage(uploader, g.ID); up.Link != "" || up.Photos != 4 {
		t.Errorf("uploader sees link %q", up.Link)
	}
	for _, action := range []string{"share", "extend"} {
		if rec := a.post("/api/galleries/"+g.ID+"/"+action, "", uploader); rec.Code != http.StatusForbidden {
			t.Errorf("uploader %s = %d", action, rec.Code)
		}
	}

	// Extending a draft adds days; the clock hasn't started.
	p = a.changeGallery(editor, g.ID, "extend")
	if p.ExpiryDays != 22 || p.ExpiresAt != nil || p.Status != statusDraft {
		t.Errorf("extend draft = %+v", p.gallery)
	}

	// The first share starts the clock.
	before := time.Now()
	p = a.changeGallery(editor, g.ID, "share")
	if p.Status != statusShared || p.State != stateNotStarted || p.FirstSharedAt == nil || p.FirstSharedAt.Before(before.Add(-time.Second)) {
		t.Fatalf("shared = %+v", p.gallery)
	}
	first := *p.FirstSharedAt
	if !p.ExpiresAt.Equal(first.AddDate(0, 0, 22)) {
		t.Errorf("expires %v, want 22 days after %v", p.ExpiresAt, first)
	}
	// Sharing again changes nothing.
	if again := a.changeGallery(owner, g.ID, "share"); !again.FirstSharedAt.Equal(first) || again.Status != statusShared {
		t.Errorf("share again = %+v", again.gallery)
	}
	if row := a.galleries(owner).Galleries[1]; row.ID != g.ID || row.State != stateNotStarted || row.ExpiresAt == nil {
		t.Errorf("dashboard row = %+v", row)
	}

	// Extending a live link adds 7 days to its expiry.
	p = a.changeGallery(editor, g.ID, "extend")
	if !p.ExpiresAt.Equal(first.AddDate(0, 0, 29)) {
		t.Errorf("extend live: expires %v", p.ExpiresAt)
	}
	// Extending an expired link opens it for 7 days from today.
	a.exec("UPDATE $schema.galleries SET first_shared_at = now() - interval '40 days' WHERE id = $1", g.ID)
	if st := a.galleryPage(owner, g.ID).State; st != stateExpired {
		t.Errorf("state = %s, want expired", st)
	}
	p = a.changeGallery(editor, g.ID, "extend")
	// Postgres's clock can run a few ms off this one (in a Docker VM): allow a minute.
	if left := time.Until(*p.ExpiresAt); left < 7*24*time.Hour || left > 8*24*time.Hour+time.Minute || p.State != stateNotStarted {
		t.Errorf("extend expired: %v left, state %s", left, p.State)
	}

	// Closed galleries can't be shared or extended.
	a.exec("UPDATE $schema.galleries SET status = 'closed' WHERE id = $1", g.ID)
	for _, action := range []string{"share", "extend"} {
		if rec := a.post("/api/galleries/"+g.ID+"/"+action, "", owner); rec.Code != http.StatusConflict || errorOf(rec) != msgGalleryClosed {
			t.Errorf("%s closed = %d %s", action, rec.Code, rec.Body.String())
		}
	}
	for _, path := range []string{"/api/galleries/nope/share", "/api/galleries/00000000-0000-0000-0000-000000000000/share"} {
		if rec := a.post(path, "", owner); rec.Code != http.StatusNotFound {
			t.Errorf("%s = %d", path, rec.Code)
		}
	}
}

func TestGalleryPhotos(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	uploader := a.withRole("sameer@example.com", auth.RoleUploader)
	g := a.createGallery(owner, galleryBody("Riya & Kabir", nil))
	var names []string
	for i := photosPage + 5; i >= 1; i-- {
		names = append(names, fmt.Sprintf("DSC_%d.JPG", i))
	}
	a.addPhotos(owner, g.ID, "Haldi", names...)
	a.addPhotos(owner, g.ID, "Wedding", "W_1.JPG")
	haldi := a.galleryPage(owner, g.ID).Functions[0]

	get := func(query string) photosResponse {
		t.Helper()
		rec := a.get("/api/galleries/"+g.ID+"/photos?"+query, uploader)
		var resp photosResponse
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &resp) != nil {
			t.Fatalf("photos?%s = %d %s", query, rec.Code, rec.Body.String())
		}
		return resp
	}
	first := get("function=" + haldi.ID)
	if first.Total != photosPage+5 || len(first.Photos) != photosPage || first.Next != photosPage {
		t.Fatalf("first page: total %d, %d photos, next %d", first.Total, len(first.Photos), first.Next)
	}
	if first.Photos[0].Filename != "DSC_1.JPG" || first.Photos[9].Filename != "DSC_10.JPG" {
		t.Errorf("order: %s, %s", first.Photos[0].Filename, first.Photos[9].Filename)
	}
	th := first.Photos[0]
	u, err := url.Parse(th.URL)
	if err != nil || u.Host != "127.0.0.1:1" || u.Path != fmt.Sprintf("/photos/galleries/%s/%s/400.webp", g.ID, th.ID) ||
		u.Query().Get("X-Amz-Signature") == "" || th.Width != 400 || th.Height != 267 {
		t.Errorf("thumbnail = %+v", th)
	}
	// The full screen view gets the 1600 px copy and the family's pick.
	if !strings.Contains(th.Full.URL, "/"+th.ID+"/1600.webp") || th.Full.Width != 1600 || th.Full.Height != 1067 || th.HDURL != "" || th.Status != pickUnseen {
		t.Errorf("full copy = %+v", th)
	}
	a.exec(`INSERT INTO $schema.picks (photo_id, gallery_id, status, set_at, device_id) VALUES ($1, $2, 'picked', now(), gen_random_uuid())`, th.ID, g.ID)
	a.exec(`INSERT INTO $schema.picks (photo_id, gallery_id, status, set_at, device_id) VALUES ($1, $2, 'maybe', now(), gen_random_uuid())`, first.Photos[1].ID, g.ID)
	// The photographer sees the 3000 px copy even when the family can't.
	a.exec(`UPDATE $schema.photos SET key_3000 = replace(key_1600, '/1600.', '/3000.'), bytes_3000 = 900000 WHERE id = $1`, th.ID)
	if got := get("function=" + haldi.ID).Photos; got[0].Status != pickPicked || got[1].Status != pickMaybe || got[2].Status != pickUnseen ||
		!strings.Contains(got[0].HDURL, "/"+th.ID+"/3000.webp") || got[1].HDURL != "" {
		t.Errorf("picks and HD: %s %s %s %q %q", got[0].Status, got[1].Status, got[2].Status, got[0].HDURL, got[1].HDURL)
	}
	// Links stay the same within a signing window, so the browser can cache.
	if again := get("function=" + haldi.ID); again.Photos[0].URL != th.URL {
		t.Error("thumbnail link changed between requests")
	}
	rest := get(fmt.Sprintf("function=%s&offset=%d", haldi.ID, first.Next))
	if len(rest.Photos) != 5 || rest.Next != 0 || rest.Photos[4].Filename != fmt.Sprintf("DSC_%d.JPG", photosPage+5) {
		t.Errorf("last page: %d photos, next %d", len(rest.Photos), rest.Next)
	}
	if past := get(fmt.Sprintf("function=%s&offset=9999", haldi.ID)); len(past.Photos) != 0 || past.Next != 0 {
		t.Errorf("past the end: %+v", past)
	}

	if rec := a.get("/api/galleries/"+g.ID+"/photos?function=nope", owner); rec.Code != http.StatusNotFound {
		t.Errorf("bad function id = %d", rec.Code)
	}
	if other := get("function=00000000-0000-0000-0000-000000000000"); other.Total != 0 || len(other.Photos) != 0 {
		t.Errorf("unknown function: %+v", other)
	}
	if rec := a.get("/api/galleries/"+g.ID+"/photos?function="+haldi.ID, nil); rec.Code != http.StatusUnauthorized {
		t.Errorf("signed out = %d", rec.Code)
	}
}
