package chuno

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/db/dbgen"
	"github.com/fateh999/chuno/internal/storage"
)

func TestPhotoSizesAndKeys(t *testing.T) {
	if got := photoSizes(false); !slices.Equal(got, []int{400, 1600}) {
		t.Errorf("sizes = %v", got)
	}
	if got := photoSizes(true); !slices.Equal(got, []int{400, 1600, 3000}) {
		t.Errorf("full-quality sizes = %v", got)
	}
	if got := photoKey("g1", "p1", 1600, "webp"); got != "galleries/g1/p1/1600.webp" {
		t.Errorf("key = %s", got)
	}
	if got := photoKey("g1", "p1", 400, "jpeg"); got != "galleries/g1/p1/400.jpg" {
		t.Errorf("jpeg key = %s", got)
	}
	a, b := newPhotoID(), newPhotoID()
	if a == b || !a.Valid || a.String()[14] != '4' {
		t.Errorf("photo ids %s %s", a, b)
	}
}

func TestOverLimit(t *testing.T) {
	tests := []struct {
		used, adding int64
		gb           int
		want         bool
	}{
		{5e9, 9e9, 0, false},
		{0, 1e9, 1, false},
		{1, 1e9, 1, true},
		{49e9, 2e9, 50, true},
		{49e9, 1e9, 50, false},
	}
	for _, tt := range tests {
		if got := overLimit(tt.used, tt.adding, tt.gb); got != tt.want {
			t.Errorf("overLimit(%d, %d, %d) = %v", tt.used, tt.adding, tt.gb, got)
		}
	}
}

func TestTidyFunction(t *testing.T) {
	for in, want := range map[string]string{" Haldi ": "Haldi", "Sangeet   Night": "Sangeet Night", "  ": "", strings.Repeat("a", 101): ""} {
		got, ok := tidyFunction(in)
		if ok != (want != "") || (ok && got != want) {
			t.Errorf("tidyFunction(%q) = %q, %v", in, got, ok)
		}
	}
}

func TestPhotoRegistrationCheck(t *testing.T) {
	gid := newPhotoID()
	pid := newPhotoID().String()
	good := func() photoRegistration {
		return photoRegistration{ID: pid, Function: " Haldi ", Filename: "DSC_0001.JPG", Width: 6000, Height: 4000, Format: "webp", Bytes: map[int]int64{400: 30e3, 1600: 300e3}}
	}
	p := good()
	row, err := p.check(dbgen.Gallery{ID: gid})
	if err != nil || p.Function != "Haldi" || row.Key400 != fmt.Sprintf("galleries/%s/%s/400.webp", gid.String(), pid) || row.Bytes1600 != 300e3 || row.Key3000 != nil {
		t.Errorf("good: %+v %v", row, err)
	}
	full := good()
	full.Bytes[3000] = 900e3
	if row, err := full.check(dbgen.Gallery{ID: gid, FullQuality: true}); err != nil || row.Key3000 == nil || *row.Bytes3000 != 900e3 {
		t.Errorf("full quality: %+v %v", row, err)
	}
	bad := []func(*photoRegistration){
		func(p *photoRegistration) { p.ID = "nope" },
		func(p *photoRegistration) { p.Filename = " " },
		func(p *photoRegistration) { p.Width = 0 },
		func(p *photoRegistration) { p.Height = maxDimension + 1 },
		func(p *photoRegistration) { p.Format = "png" },
		func(p *photoRegistration) { delete(p.Bytes, 400) },
		func(p *photoRegistration) { p.Bytes[3000] = 1 }, // not a full-quality gallery
		func(p *photoRegistration) { p.Bytes[1600] = maxPhotoBytes },
		func(p *photoRegistration) { p.Function = "" },
	}
	for i, change := range bad {
		p := good()
		change(&p)
		if _, err := p.check(dbgen.Gallery{ID: gid}); err == nil {
			t.Errorf("bad %d: no error", i)
		}
	}
}

type linksResponse struct {
	Photos []photoLinks `json:"photos"`
}

func linkBody(n int, sizes []int, bytes int64) string {
	var req linkRequest
	for range n {
		req.Photos = append(req.Photos, linkPhoto{Format: "webp", Sizes: sizes, Bytes: bytes})
	}
	b, _ := json.Marshal(req)
	return string(b)
}

func (a *authTest) uploadLinks(ck *http.Cookie, galleryID, body string) []photoLinks {
	a.t.Helper()
	rec := a.post("/api/galleries/"+galleryID+"/upload-links", body, ck)
	var resp linksResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &resp) != nil {
		a.t.Fatalf("upload-links = %d %s", rec.Code, rec.Body.String())
	}
	return resp.Photos
}

func (a *authTest) uploadStatus(ck *http.Cookie, galleryID string) uploadStatusResponse {
	a.t.Helper()
	rec := a.get("/api/galleries/"+galleryID+"/upload", ck)
	var resp uploadStatusResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &resp) != nil {
		a.t.Fatalf("upload status = %d %s", rec.Code, rec.Body.String())
	}
	return resp
}

func registerBody(last bool, photos ...photoRegistration) string {
	b, _ := json.Marshal(registerRequest{Photos: photos, Last: last})
	return string(b)
}

func reg(id, function, name string) photoRegistration {
	return photoRegistration{ID: id, Function: function, Filename: name, Width: 6000, Height: 4000, Format: "webp", Bytes: map[int]int64{400: 40e3, 1600: 400e3}}
}

func TestUploadFlow(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	uploader := a.withRole("sameer@example.com", auth.RoleUploader)
	g := a.createGallery(owner, galleryBody("Riya & Kabir", nil))

	st := a.uploadStatus(uploader, g.ID)
	if st.Blocked != "" || !slices.Equal(st.Sizes, []int{400, 1600}) || len(st.Functions) != 0 || st.UsedBytes != 0 || st.Gallery.Name != "Riya & Kabir" {
		t.Errorf("status = %+v", st)
	}

	// Links are signed PUTs for the gallery's own folder, with the content type.
	links := a.uploadLinks(uploader, g.ID, linkBody(3, []int{400, 1600}, 440e3))
	if len(links) != 3 || links[0].ID == links[1].ID {
		t.Fatalf("links = %+v", links)
	}
	u, err := url.Parse(links[0].URLs[1600])
	if err != nil || u.Host != "127.0.0.1:1" || u.Path != fmt.Sprintf("/photos/galleries/%s/%s/1600.webp", g.ID, links[0].ID) ||
		!strings.Contains(u.Query().Get("X-Amz-SignedHeaders"), "content-type") || u.Query().Get("X-Amz-Expires") != "900" {
		t.Errorf("link = %s", links[0].URLs[1600])
	}
	if list := a.galleries(owner); !list.Galleries[0].Uploading {
		t.Error("dashboard: not uploading after links")
	}

	// Register in two batches; the first batch is sent twice.
	first := registerBody(false, reg(links[0].ID, "Haldi", "DSC_0001.JPG"), reg(links[1].ID, "Wedding", "DSC_0101.JPG"))
	for i, want := range []int64{2, 0} {
		rec := a.post("/api/galleries/"+g.ID+"/photos", first, uploader)
		var resp registerResponse
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &resp) != nil || resp.Added != want || resp.Photos != 2 {
			t.Errorf("register %d: %d %s", i, rec.Code, rec.Body.String())
		}
	}
	rec := a.post("/api/galleries/"+g.ID+"/photos", registerBody(true, reg(links[2].ID, " Haldi", "DSC_0002.JPG")), uploader)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"photos":3`) {
		t.Errorf("last batch: %d %s", rec.Code, rec.Body.String())
	}

	st = a.uploadStatus(owner, g.ID)
	if !slices.Equal(st.Functions, []uploadFunction{{"Haldi", 2}, {"Wedding", 1}}) || st.UsedBytes != 3*440e3 || st.Gallery.Photos != 3 {
		t.Errorf("after upload: %+v", st)
	}
	list := a.galleries(owner)
	if g := list.Galleries[0]; g.Photos != 3 || g.Uploading {
		t.Errorf("dashboard row: %+v", g)
	}
	if list.Usage.Bytes != 3*440e3 || list.Usage.Photos != 3 || a.storage(owner).Usage.Photos != 3 {
		t.Errorf("usage = %+v", list.Usage)
	}
	var key string
	var by pgtype.UUID
	a.mustScan("SELECT key_1600, created_by FROM $schema.photos WHERE id = $1", []any{links[1].ID}, &key, &by)
	if key != fmt.Sprintf("galleries/%s/%s/1600.webp", g.ID, links[1].ID) || !by.Valid {
		t.Errorf("stored key %s, by %v", key, by)
	}
}

// TestUploadSkipsWhatIsThere: the status lists photos already in (by
// function, filename and original size) and links can be asked for again
// for the same photo id.
func TestUploadSkipsWhatIsThere(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	g := a.createGallery(owner, galleryBody("Riya & Kabir", nil))
	other := a.createGallery(owner, galleryBody("Meher & Ishaan", nil))
	links := a.uploadLinks(owner, g.ID, linkBody(3, []int{400, 1600}, 440e3))

	withSize := func(p photoRegistration, size int64) photoRegistration {
		p.OriginalBytes = size
		return p
	}
	body := registerBody(true,
		withSize(reg(links[0].ID, "Haldi", "DSC_0001.JPG"), 8_123_456),
		withSize(reg(links[1].ID, "Wedding", "DSC_0001.JPG"), 7_000_000),
		reg(links[2].ID, "Wedding", "DSC_0002.JPG"), // from a page older than original sizes
	)
	if rec := a.post("/api/galleries/"+g.ID+"/photos", body, owner); rec.Code != http.StatusOK {
		t.Fatalf("register: %d %s", rec.Code, rec.Body.String())
	}
	st := a.uploadStatus(owner, g.ID)
	slices.SortFunc(st.Uploaded, func(x, y uploadedPhoto) int { return strings.Compare(x.Function, y.Function) })
	want := []uploadedPhoto{{"Haldi", "DSC_0001.JPG", 8_123_456}, {"Wedding", "DSC_0001.JPG", 7_000_000}}
	if !slices.Equal(st.Uploaded, want) {
		t.Errorf("uploaded = %+v", st.Uploaded)
	}
	if st := a.uploadStatus(owner, other.ID); st.Uploaded == nil || len(st.Uploaded) != 0 {
		t.Errorf("other gallery uploaded = %#v", st.Uploaded)
	}

	// Asking again for an id that isn't registered keeps it; a registered one
	// gets a new id, so a photo is never overwritten.
	fresh := newPhotoID().String()
	again := func(ids ...string) *httptest.ResponseRecorder {
		var req linkRequest
		for _, id := range ids {
			req.Photos = append(req.Photos, linkPhoto{ID: id, Format: "webp", Sizes: []int{400, 1600}, Bytes: 1e3})
		}
		b, _ := json.Marshal(req)
		return a.post("/api/galleries/"+g.ID+"/upload-links", string(b), owner)
	}
	rec := again(fresh, links[0].ID, "")
	var resp linksResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &resp) != nil {
		t.Fatalf("links again: %d %s", rec.Code, rec.Body.String())
	}
	if resp.Photos[0].ID != fresh || resp.Photos[1].ID == links[0].ID || resp.Photos[2].ID == "" ||
		!strings.Contains(resp.Photos[0].URLs[400], fmt.Sprintf("/galleries/%s/%s/400.webp", g.ID, fresh)) {
		t.Errorf("links again = %+v", resp.Photos)
	}
	for _, ids := range [][]string{{fresh, fresh}, {"nope"}} {
		if rec := again(ids...); rec.Code != http.StatusBadRequest {
			t.Errorf("ids %v: %d", ids, rec.Code)
		}
	}
	bad := withSize(reg(fresh, "Haldi", "x.jpg"), -1)
	if rec := a.post("/api/galleries/"+g.ID+"/photos", registerBody(false, bad), owner); rec.Code != http.StatusBadRequest {
		t.Errorf("negative original size: %d", rec.Code)
	}
}

func TestUploadRefusals(t *testing.T) {
	a := newAuthTest(t, fakeS3, map[string]string{"MAX_STORAGE_GB": "1"})
	owner := a.owner()
	uploader := a.withRole("sameer@example.com", auth.RoleUploader)
	g := a.createGallery(owner, galleryBody("Riya & Kabir", nil))
	full := a.createGallery(owner, galleryBody("Meher & Ishaan", func(r *galleryRequest) { r.FullQuality = true }))
	path := "/api/galleries/" + g.ID + "/upload-links"

	bad := []string{
		linkBody(1, []int{400, 1600, 3000}, 1e6), // full quality is off
		linkBody(1, []int{400}, 1e6),
		linkBody(1, []int{400, 1600}, 0),
		linkBody(maxUploadBatch+1, []int{400, 1600}, 1e6),
		`{"photos":[]}`,
		strings.Replace(linkBody(1, []int{400, 1600}, 1e6), "webp", "png", 1),
	}
	for _, body := range bad {
		if rec := a.post(path, body, owner); rec.Code != http.StatusBadRequest || errorOf(rec) != msgUploadBad {
			t.Errorf("%s: %d %s", body, rec.Code, rec.Body.String())
		}
	}
	if got := a.uploadLinks(owner, full.ID, linkBody(1, []int{400, 1600, 3000}, 1e6)); len(got[0].URLs) != 3 {
		t.Errorf("full quality links = %+v", got)
	}
	if rec := a.post("/api/galleries/"+full.ID+"/upload-links", linkBody(1, []int{400, 1600}, 1e6), owner); rec.Code != http.StatusBadRequest {
		t.Errorf("full quality without 3000: %d", rec.Code)
	}
	if rec := a.get("/api/galleries/"+newPhotoID().String()+"/upload", owner); rec.Code != http.StatusNotFound {
		t.Errorf("unknown gallery: %d", rec.Code)
	}
	if rec := a.post(path, linkBody(1, []int{400, 1600}, 1e6), nil); rec.Code != http.StatusUnauthorized {
		t.Errorf("signed out: %d", rec.Code)
	}

	// The storage limit counts what is stored plus this batch.
	links := a.uploadLinks(owner, g.ID, linkBody(1, []int{400, 1600}, 440e3))
	big := reg(links[0].ID, "Haldi", "DSC_0001.JPG")
	big.Bytes = map[int]int64{400: 100e6, 1600: 100e6}
	if rec := a.post("/api/galleries/"+g.ID+"/photos", registerBody(true, big), owner); rec.Code != http.StatusOK {
		t.Fatalf("register: %d %s", rec.Code, rec.Body.String())
	}
	full1 := fmt.Sprintf(msgUploadFull, 1)
	if rec := a.post(path, linkBody(5, []int{400, 1600}, 170e6), uploader); rec.Code != http.StatusConflict || errorOf(rec) != full1 {
		t.Errorf("over the limit: %d %s", rec.Code, rec.Body.String())
	}
	a.uploadLinks(uploader, g.ID, linkBody(4, []int{400, 1600}, 170e6))

	// Failing storage pauses uploads, with words for who is asking.
	a.exec("UPDATE $schema.storage_configs SET failure = 'no_bucket', failing_since = now()")
	if st := a.uploadStatus(owner, g.ID); st.Blocked != msgUploadPausedOwner {
		t.Errorf("owner sees %q", st.Blocked)
	}
	if st := a.uploadStatus(uploader, g.ID); st.Blocked != msgUploadPaused {
		t.Errorf("uploader sees %q", st.Blocked)
	}
	if rec := a.post(path, linkBody(1, []int{400, 1600}, 1e3), uploader); rec.Code != http.StatusConflict || errorOf(rec) != msgUploadPaused {
		t.Errorf("links while failing: %d %s", rec.Code, rec.Body.String())
	}
	a.exec("UPDATE $schema.storage_configs SET failure = '', failing_since = NULL")

	// A changed install bucket leaves the gallery without keys: paused too.
	h := newAuthTestRouter(a, map[string]string{"S3_ENDPOINT": "http://127.0.0.1:1", "S3_BUCKET": "other", "S3_ACCESS_KEY_ID": "k", "S3_SECRET_ACCESS_KEY": "s"})
	if rec := postJSON(h, path, linkBody(1, []int{400, 1600}, 1e3), uploader); rec.Code != http.StatusConflict || errorOf(rec) != msgUploadPaused {
		t.Errorf("links after the install bucket changed: %d %s", rec.Code, rec.Body.String())
	}

	// Closed galleries take no photos.
	a.exec("UPDATE $schema.galleries SET status = 'closed' WHERE id = $1", g.ID)
	if rec := a.post(path, linkBody(1, []int{400, 1600}, 1e3), owner); rec.Code != http.StatusConflict || errorOf(rec) != msgUploadClosed {
		t.Errorf("closed links: %d %s", rec.Code, rec.Body.String())
	}
	if rec := a.post("/api/galleries/"+g.ID+"/photos", registerBody(false, reg(newPhotoID().String(), "Haldi", "x.jpg")), owner); rec.Code != http.StatusConflict {
		t.Errorf("closed register: %d %s", rec.Code, rec.Body.String())
	}
}

// TestUploadToBucket puts copies into a real bucket with the links, the way
// the browser does.
func TestUploadToBucket(t *testing.T) {
	s3 := testS3(t)
	a := newAuthTest(t, map[string]string{
		"S3_ENDPOINT": s3.Endpoint, "S3_BUCKET": s3.Bucket, "S3_ACCESS_KEY_ID": s3.AccessKeyID,
		"S3_SECRET_ACCESS_KEY": s3.SecretAccessKey, "STORAGE_PREFIX": "chuno-test/upload",
	})
	owner := a.owner()
	g := a.createGallery(owner, galleryBody("Riya & Kabir", nil))
	links := a.uploadLinks(owner, g.ID, linkBody(1, []int{400, 1600}, 20))
	put := func(link, contentType string) int {
		req, _ := http.NewRequestWithContext(a.ctx, http.MethodPut, link, bytes.NewReader([]byte("RIFF-not-really-webp")))
		req.Header.Set("Content-Type", contentType)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.Copy(io.Discard, res.Body)
		_ = res.Body.Close()
		return res.StatusCode
	}
	if code := put(links[0].URLs[400], "image/jpeg"); code != http.StatusForbidden {
		t.Errorf("PUT with another content type = %d, want 403", code)
	}
	for _, size := range []int{400, 1600} {
		if code := put(links[0].URLs[size], "image/webp"); code != http.StatusOK {
			t.Fatalf("PUT %d = %d", size, code)
		}
	}
	// The copy is there, under the prefix, and private.
	b, err := a.bucketOf()
	if err != nil {
		t.Fatal(err)
	}
	get, err := b.PresignGet(a.ctx, photoKey(g.ID, links[0].ID, 1600, "webp"), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	res, err := http.Get(get) //nolint:gosec,noctx // test link
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	_ = res.Body.Close()
	if res.StatusCode != http.StatusOK || string(body) != "RIFF-not-really-webp" || !strings.Contains(get, "/chuno-test/upload/galleries/") {
		t.Errorf("GET %s = %d %q", get, res.StatusCode, body)
	}
}

func (a *authTest) mustScan(sql string, args []any, dest ...any) {
	a.t.Helper()
	sql = strings.ReplaceAll(sql, "$schema", pgx.Identifier{a.schema}.Sanitize())
	if err := a.pool.QueryRow(a.ctx, sql, args...).Scan(dest...); err != nil {
		a.t.Fatal(err)
	}
}

// bucketOf is the bucket of the current storage.
func (a *authTest) bucketOf() (*storage.Bucket, error) {
	var sc dbgen.StorageConfig
	err := a.db.Tx(httptest.NewRequest(http.MethodGet, "/", nil), func(q *dbgen.Queries) error {
		var err error
		sc, err = q.GetCurrentStorageConfig(a.ctx)
		return err
	})
	if err != nil {
		return nil, err
	}
	api := newStorageAPI(newAuthAPI(a.cfg, a.db, a.setup, quietLogger), nil)
	return api.bucketFor(&sc)
}
