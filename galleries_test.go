package chuno

import (
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/fateh999/chuno/internal/auth"
)

func TestGalleryState(t *testing.T) {
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	ago := func(d time.Duration) *time.Time { t := now.Add(-d); return &t }
	day := 24 * time.Hour
	tests := []struct {
		name   string
		status string
		shared *time.Time
		days   int
		picks  int64
		want   string
	}{
		{"new gallery", statusDraft, nil, 15, 0, stateDraft},
		{"draft ignores a stray share time", statusDraft, ago(day), 15, 0, stateDraft},
		{"shared without a share time", statusShared, nil, 15, 0, stateDraft},
		{"shared, no picks", statusShared, ago(day), 15, 0, stateNotStarted},
		{"shared, some picks", statusShared, ago(day), 15, 212, stateInProgress},
		{"last moment", statusShared, ago(15*day - time.Second), 15, 3, stateInProgress},
		{"link ran out", statusShared, ago(15 * day), 15, 3, stateExpired},
		{"custom expiry still open", statusShared, ago(40 * day), 45, 0, stateNotStarted},
		{"submitted", statusSubmitted, ago(2 * day), 7, 300, stateSubmitted},
		{"submitted, after expiry", statusSubmitted, ago(30 * day), 7, 300, stateSubmitted},
		{"closed", statusClosed, ago(day), 7, 10, stateClosed},
	}
	for _, tt := range tests {
		if got := galleryState(tt.status, tt.shared, tt.days, tt.picks, now); got != tt.want {
			t.Errorf("%s: state %q, want %q", tt.name, got, tt.want)
		}
	}
	if expiresAt(nil, 7) != nil {
		t.Error("expiresAt before sharing: want nil")
	}
	if got := expiresAt(ago(0), 7); !got.Equal(now.Add(7 * day)) {
		t.Errorf("expiresAt = %v", got)
	}
}

func TestCountGalleries(t *testing.T) {
	var list []gallery
	for _, s := range []string{stateDraft, stateNotStarted, stateInProgress, stateInProgress, stateSubmitted, stateExpired, stateClosed} {
		list = append(list, gallery{State: s})
	}
	if got := countGalleries(list); got != (galleryCounts{Active: 6, Waiting: 3, Ready: 1}) {
		t.Errorf("counts = %+v", got)
	}
}

func TestGalleryRequestCheck(t *testing.T) {
	ok := galleryRequest{Name: " Meher & Ishaan ", EventType: "wedding", EventDate: "2026-12-05", AlbumLimit: 300, ExpiryDays: 15}
	if _, field, msg := ok.check(Limits{}); msg != "" || ok.Name != "Meher & Ishaan" || ok.Downloads != "off" {
		t.Errorf("good request: %s %s %+v", field, msg, ok)
	}
	bad := []struct {
		change     func(*galleryRequest)
		field, msg string
	}{
		{func(r *galleryRequest) { r.Name = "  " }, "name", msgGalleryName},
		{func(r *galleryRequest) { r.Name = strings.Repeat("é", 101) }, "name", msgGalleryNameLong},
		{func(r *galleryRequest) { r.EventType = "birthday" }, "eventType", msgEventType},
		{func(r *galleryRequest) { r.EventDate = "" }, "eventDate", msgEventDate},
		{func(r *galleryRequest) { r.EventDate = "2026-02-30" }, "eventDate", msgEventDate},
		{func(r *galleryRequest) { r.AlbumLimit = 0 }, "albumLimit", msgAlbumLimit},
		{func(r *galleryRequest) { r.AlbumLimit = 10001 }, "albumLimit", msgAlbumLimit},
		{func(r *galleryRequest) { r.ExpiryDays = 0 }, "expiryDays", "Enter a number of days from 1 to 365."},
		{func(r *galleryRequest) { r.ExpiryDays = 366 }, "expiryDays", "Enter a number of days from 1 to 365."},
		{func(r *galleryRequest) { r.Downloads = "everything" }, "downloads", msgDownloads},
	}
	for _, tt := range bad {
		req := ok
		tt.change(&req)
		if _, field, msg := req.check(Limits{}); field != tt.field || msg != tt.msg {
			t.Errorf("%+v: %s %q, want %s %q", req, field, msg, tt.field, tt.msg)
		}
	}
}

// MAX_LINK_EXPIRY_DAYS holds for new galleries, saved settings and +7 days.
func TestLinkExpiryLimit(t *testing.T) {
	a := newAuthTest(t, withEnv(fakeS3, "MAX_LINK_EXPIRY_DAYS", "30"))
	owner := a.owner()
	if got := a.galleries(owner); got.MaxExpiryDays != 30 {
		t.Errorf("max expiry = %d", got.MaxExpiryDays)
	}
	const want = "Enter a number of days from 1 to 30."
	long := func(r *galleryRequest) { r.ExpiryDays = 31 }
	if rec := a.send(http.MethodPost, "/api/galleries", galleryBody("Too long", long), owner); rec.Code != http.StatusBadRequest || errorOf(rec) != want {
		t.Errorf("new with 31 days = %d %s", rec.Code, rec.Body.String())
	}
	g := a.createGallery(owner, galleryBody("Riya & Kabir", func(r *galleryRequest) { r.ExpiryDays = 30 }))
	at := "/api/galleries/" + g.ID
	if rec := a.send(http.MethodPut, at+"/settings", settingsBody(func(r *settingsRequest) { r.ExpiryDays = 31 }), owner); rec.Code != http.StatusBadRequest || errorOf(rec) != want {
		t.Errorf("save 31 days = %d %s", rec.Code, rec.Body.String())
	}

	// Not shared yet: 37 days from the first share is too far.
	extend := func(status int, days int) {
		t.Helper()
		if rec := a.send(http.MethodPost, at+"/extend", "", owner); rec.Code != status {
			t.Errorf("extend = %d %s, want %d", rec.Code, rec.Body.String(), status)
		}
		if p := a.galleryPage(owner, g.ID); p.ExpiryDays != days {
			t.Errorf("after extend: %d days, want %d", p.ExpiryDays, days)
		}
	}
	extend(http.StatusConflict, 30)
	// Shared 10 days ago, 20 left: 27 is fine, 34 is not.
	a.exec(`UPDATE $schema.galleries SET status = 'shared', first_shared_at = now() - interval '10 days' WHERE id = $1`, g.ID)
	extend(http.StatusOK, 37)
	extend(http.StatusConflict, 37)
}

// withEnv is env with one more variable.
func withEnv(env map[string]string, name, value string) map[string]string {
	env = maps.Clone(env)
	env[name] = value
	return env
}

func TestExpiryDays(t *testing.T) {
	for limit, want := range map[int]int{0: 365, 30: 30, 365: 365, 1000: 365} {
		if got := (Limits{MaxLinkExpiryDays: limit}).expiryDays(); got != want {
			t.Errorf("limit %d: %d days, want %d", limit, got, want)
		}
	}
}

// fakeS3 is install storage for tests that never talk to the bucket.
var fakeS3 = map[string]string{
	"S3_ENDPOINT": "http://127.0.0.1:1", "S3_BUCKET": "photos",
	"S3_ACCESS_KEY_ID": "k", "S3_SECRET_ACCESS_KEY": "s",
}

func galleryBody(name string, change func(*galleryRequest)) string {
	req := galleryRequest{Name: name, EventType: "wedding", EventDate: "2026-12-05", AlbumLimit: 300, ExpiryDays: 15, Watermark: true}
	if change != nil {
		change(&req)
	}
	b, _ := json.Marshal(req)
	return string(b)
}

func (a *authTest) galleries(ck *http.Cookie) galleriesResponse {
	a.t.Helper()
	rec := a.get("/api/galleries", ck)
	var resp galleriesResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &resp) != nil {
		a.t.Fatalf("GET /api/galleries = %d %s", rec.Code, rec.Body.String())
	}
	return resp
}

func (a *authTest) createGallery(ck *http.Cookie, body string) gallery {
	a.t.Helper()
	rec := a.post("/api/galleries", body, ck)
	var g gallery
	if rec.Code != http.StatusCreated || json.Unmarshal(rec.Body.Bytes(), &g) != nil {
		a.t.Fatalf("POST /api/galleries = %d %s", rec.Code, rec.Body.String())
	}
	return g
}

func TestGalleriesNeedStorage(t *testing.T) {
	a := newAuthTest(t)
	owner := a.owner()
	editor := a.withRole("pooja@example.com", auth.RoleEditor)
	if got := a.galleries(owner); got.Blocked != msgGalleryConnectStorage || got.StorageConnected || len(got.Galleries) != 0 {
		t.Errorf("owner: %+v", got)
	}
	if got := a.galleries(editor).Blocked; got != msgGalleryAskOwner {
		t.Errorf("editor blocked = %q", got)
	}
	rec := a.post("/api/galleries", galleryBody("Riya & Kabir", nil), editor)
	if rec.Code != http.StatusConflict || errorOf(rec) != msgGalleryAskOwner {
		t.Errorf("create without storage: %d %s", rec.Code, rec.Body.String())
	}
	// Storage set by the install, and not editable in the app.
	h := newAuthTestRouter(a, map[string]string{"STORAGE_SETTINGS_EDITABLE": "false"})
	rec = postJSON(h, "/api/galleries", galleryBody("Riya & Kabir", nil), owner)
	if rec.Code != http.StatusConflict || errorOf(rec) != msgGalleryNoStorage {
		t.Errorf("create without install storage: %d %s", rec.Code, rec.Body.String())
	}
}

func TestGalleries(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	editor := a.withRole("pooja@example.com", auth.RoleEditor)
	uploader := a.withRole("sameer@example.com", auth.RoleUploader)

	// Validation comes first, field by field.
	rec := a.post("/api/galleries", galleryBody("", nil), owner)
	var e apiError
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	if rec.Code != http.StatusBadRequest || e.Field != "name" || e.Error != msgGalleryName {
		t.Errorf("no name: %d %s", rec.Code, rec.Body.String())
	}

	// Three galleries with different settings.
	first := a.createGallery(owner, galleryBody("Riya & Kabir", nil))
	if first.State != stateDraft || first.Status != statusDraft || first.FirstSharedAt != nil || first.ExpiresAt != nil ||
		first.Downloads != "off" || first.FullQuality || !first.Watermark || first.ExpiryDays != 15 || first.EventDate != "2026-12-05" {
		t.Errorf("first = %+v", first)
	}
	a.createGallery(editor, galleryBody("Sana & Arjun", func(r *galleryRequest) {
		r.EventType, r.ExpiryDays, r.PIN, r.Downloads = "engagement", 7, true, "picks"
	}))
	third := a.createGallery(owner, galleryBody("Meher & Ishaan", func(r *galleryRequest) {
		r.EventType, r.ExpiryDays, r.AlbumLimit, r.Watermark, r.FullQuality, r.Downloads = "other", 45, 80, false, true, "all"
	}))
	if third.ExpiryDays != 45 || third.AlbumLimit != 80 || third.Watermark || !third.FullQuality || third.Downloads != "all" || third.EventType != "other" {
		t.Errorf("third = %+v", third)
	}

	// Uploaders see the list but can't create.
	if rec := a.post("/api/galleries", galleryBody("Nope", nil), uploader); rec.Code != http.StatusForbidden ||
		errorOf(rec) != "Only the studio owner or an editor can do that." {
		t.Errorf("uploader create = %d %q", rec.Code, errorOf(rec))
	}
	if rec := a.get("/api/galleries", nil); rec.Code != http.StatusUnauthorized {
		t.Errorf("signed out list = %d", rec.Code)
	}
	list := a.galleries(uploader)
	if len(list.Galleries) != 3 || list.Galleries[0].Name != "Meher & Ishaan" || list.Galleries[2].ID != first.ID {
		t.Fatalf("list = %+v", list.Galleries)
	}
	if list.Counts != (galleryCounts{Active: 3}) || list.Blocked != "" || !list.StorageConnected || list.Usage.Galleries != 3 {
		t.Errorf("list = %+v", list)
	}
	if got := a.storage(owner).Usage.Galleries; got != 3 {
		t.Errorf("storage card galleries = %d", got)
	}

	// One gallery.
	rec = a.get("/api/galleries/"+first.ID, uploader)
	var got gallery
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &got) != nil || got.Name != "Riya & Kabir" {
		t.Errorf("GET one = %d %s", rec.Code, rec.Body.String())
	}
	for _, id := range []string{"nope", "00000000-0000-0000-0000-000000000000"} {
		if rec := a.get("/api/galleries/"+id, owner); rec.Code != http.StatusNotFound {
			t.Errorf("GET %s = %d", id, rec.Code)
		}
	}

	// Later issues set these fields; the states follow.
	a.exec("UPDATE $schema.galleries SET status = 'shared', first_shared_at = now() - interval '2 days' WHERE name = 'Sana & Arjun'")
	a.exec("UPDATE $schema.galleries SET status = 'submitted', first_shared_at = now() - interval '20 days' WHERE name = 'Meher & Ishaan'")
	a.exec("UPDATE $schema.galleries SET status = 'shared', first_shared_at = now() - interval '16 days' WHERE name = 'Riya & Kabir'")
	list = a.galleries(owner)
	states := map[string]string{}
	for _, g := range list.Galleries {
		states[g.Name] = g.State
	}
	want := map[string]string{"Sana & Arjun": stateNotStarted, "Meher & Ishaan": stateSubmitted, "Riya & Kabir": stateExpired}
	for name, s := range want {
		if states[name] != s {
			t.Errorf("%s: state %q, want %q", name, states[name], s)
		}
	}
	if list.Counts != (galleryCounts{Active: 3, Waiting: 1, Ready: 1}) {
		t.Errorf("counts = %+v", list.Counts)
	}
	for _, g := range list.Galleries {
		if g.Name == "Sana & Arjun" && (g.ExpiresAt == nil || time.Until(*g.ExpiresAt) < 4*24*time.Hour) {
			t.Errorf("Sana & Arjun expires %v", g.ExpiresAt)
		}
	}
}

// Each gallery keeps the storage it was made with.
func TestGalleryKeepsItsStorage(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	a.createGallery(owner, galleryBody("Old", nil))
	// The install's variables now point at another bucket.
	b := newAuthTestRouter(a, map[string]string{"S3_ENDPOINT": "http://127.0.0.1:2", "S3_BUCKET": "photos2", "S3_ACCESS_KEY_ID": "k", "S3_SECRET_ACCESS_KEY": "s"})
	if rec := postJSON(b, "/api/galleries", galleryBody("New", nil), owner); rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	var buckets []string
	rows, err := a.pool.Query(a.ctx, "SELECT s.bucket FROM "+pgx.Identifier{a.schema, "galleries"}.Sanitize()+" g JOIN "+
		pgx.Identifier{a.schema, "storage_configs"}.Sanitize()+" s ON s.id = g.storage_config_id ORDER BY g.created_at")
	if err == nil {
		buckets, err = pgx.CollectRows(rows, pgx.RowTo[string])
	}
	if err != nil || len(buckets) != 2 || buckets[0] != "photos" || buckets[1] != "photos2" {
		t.Errorf("buckets = %v, %v", buckets, err)
	}
}

func TestGalleryLimit(t *testing.T) {
	a := newAuthTest(t, fakeS3, map[string]string{"MAX_ACTIVE_GALLERIES": "2"})
	owner := a.owner()
	a.createGallery(owner, galleryBody("One", nil))
	a.createGallery(owner, galleryBody("Two", nil))
	full := fmt.Sprintf(msgGalleryLimit, 2)
	if rec := a.post("/api/galleries", galleryBody("Three", nil), owner); rec.Code != http.StatusConflict || errorOf(rec) != full {
		t.Errorf("third = %d %s", rec.Code, rec.Body.String())
	}
	if got := a.galleries(owner); got.Blocked != full || !got.StorageConnected {
		t.Errorf("blocked = %+v", got)
	}
	// Closed galleries don't count.
	a.exec("UPDATE $schema.galleries SET status = 'closed' WHERE name = 'One'")
	a.createGallery(owner, galleryBody("Three", nil))
	if got := a.galleries(owner); got.Counts.Active != 2 || len(got.Galleries) != 3 {
		t.Errorf("after closing one: %+v", got.Counts)
	}
}

// The Limits hook decides, and requests at the same moment can't get past it.
func TestGalleryLimitsHook(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	opts := Options{Limits: func(*http.Request) (Limits, error) {
		return Limits{MaxActiveGalleries: 1}, nil
	}}
	h := newRouter(a.cfg, opts, a.db, nil, quietLogger, a.setup)
	a.galleries(owner) // makes the install's storage row first
	var wg sync.WaitGroup
	codes := make(chan int, 30)
	for i := range 30 {
		wg.Go(func() {
			codes <- postJSON(h, "/api/galleries", galleryBody(fmt.Sprintf("G%d", i), nil), owner).Code
		})
	}
	wg.Wait()
	close(codes)
	created := 0
	for c := range codes {
		switch c {
		case http.StatusCreated:
			created++
		case http.StatusConflict:
		default:
			t.Errorf("status %d", c)
		}
	}
	if created != 1 {
		t.Errorf("%d galleries created, want 1", created)
	}
}
