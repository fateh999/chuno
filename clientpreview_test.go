package chuno

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/fateh999/chuno/internal/auth"
)

// previewToken follows "Preview as client" and returns the token it sends
// the browser to.
func (a *authTest) previewToken(id string, ck *http.Cookie) string {
	a.t.Helper()
	rec := a.get("/api/galleries/"+id+"/preview", ck)
	loc := rec.Header().Get("Location")
	if rec.Code != http.StatusSeeOther || !strings.HasPrefix(loc, clientLinkPath+"preview.") {
		a.t.Fatalf("preview = %d %q %s", rec.Code, loc, rec.Body.String())
	}
	return strings.TrimPrefix(loc, clientLinkPath)
}

func TestClientPreview(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	// With a PIN, and the family has picked one photo on one phone.
	id, token, pin := a.sharedGallery(owner, "Riya & Kabir", true)
	family, _ := a.clientCall(token, "pin", deviceBody(phoneA, pin), nil)
	ck := clientCookieOf(family)
	v := a.clientOpen(token, phoneA, ck)
	haldi := a.swipePage(token, v.Functions[0].ID, 0, ck).Photos
	a.sendPicks(token, picksBody(phoneA, 0, change(haldi[0].ID, pickPicked, time.Now())), ck)
	snapshot := func() string {
		var s string
		a.mustScan(`SELECT (SELECT count(*) FROM $schema.client_devices WHERE gallery_id = $1)::text || ' devices, ' ||
			(SELECT string_agg(photo_id::text || '=' || status, ',' ORDER BY photo_id) FROM $schema.picks WHERE gallery_id = $1) || ', ' ||
			(SELECT status FROM $schema.galleries WHERE id = $1)`, []any{id}, &s)
		return s
	}
	before := snapshot()

	// The studio previews: no PIN asked, the family's picks shown, and a banner.
	pv := a.previewToken(id, owner)
	view := a.clientOpen(pv, phoneB, nil)
	if !view.Preview || view.State != clientOpen || view.Returning || len(view.Functions) != 2 {
		t.Fatalf("preview view = %+v", view)
	}
	if p := a.swipePage(pv, view.Functions[0].ID, 0, nil).Photos; len(p) != 2 || p[0].Status != pickPicked {
		t.Errorf("preview photos = %+v", p)
	}
	if rec := a.get(clientAPIPath+pv+"/picks?device="+phoneB, nil); rec.Code != http.StatusOK {
		t.Errorf("sync in preview = %d", rec.Code)
	}
	if rec := a.get(clientAPIPath+pv+"/review", nil); rec.Code != http.StatusOK {
		t.Errorf("review in preview = %d %s", rec.Code, rec.Body.String())
	}

	// Nothing it does is saved: no start, picks, PIN or submit.
	for path, body := range map[string]string{
		"start":  deviceBody(phoneB, ""),
		"picks":  picksBody(phoneB, 30, change(haldi[1].ID, pickPicked, time.Now()), change(haldi[0].ID, pickSkipped, time.Now())),
		"pin":    deviceBody(phoneB, "0000"),
		"submit": deviceBody(phoneB, ""),
	} {
		if rec := a.post(clientAPIPath+pv+"/"+path, body, nil); rec.Code != http.StatusForbidden || errorOf(rec) != msgPreview {
			t.Errorf("%s in preview = %d %s", path, rec.Code, rec.Body.String())
		}
	}
	if after := snapshot(); after != before {
		t.Errorf("preview changed the gallery:\n %s\nto\n %s", before, after)
	}
	if page := a.galleryPage(owner, id); page.Devices != 1 {
		t.Errorf("devices on the gallery page = %d, want the family's phone only", page.Devices)
	}

	// Once the family has sent their picks, the preview still says it's one.
	a.submit(token, phoneA, ck)
	if v := a.clientOpen(pv, phoneB, nil); !v.Preview || v.State != clientSubmitted || v.Submission == nil {
		t.Errorf("preview after submit = %+v", v)
	}
	if v := a.clientOpen(token, phoneA, ck); v.Preview {
		t.Error("the family's own view says preview")
	}

	// Only people who manage the gallery can preview.
	if rec := a.get("/api/galleries/"+id+"/preview", a.member(owner, "up@example.com", auth.RoleUploader)); rec.Code != http.StatusForbidden {
		t.Errorf("uploader preview = %d", rec.Code)
	}
	if rec := a.get("/api/galleries/00000000-0000-4000-8000-000000000000/preview", owner); rec.Code != http.StatusNotFound {
		t.Errorf("unknown gallery preview = %d", rec.Code)
	}

	// An expired or forged token is a link that doesn't exist.
	tokens := auth.NewPreviewTokens(a.cfg.SecretKey)
	parsed, err := uuidOf(id)
	if err != nil {
		t.Fatal(err)
	}
	gid := parsed.Bytes
	expired := tokens.Make(gid, time.Now().Add(-time.Second))
	forged := auth.NewPreviewTokens("not the install's secret key at all").Make(gid, time.Now().Add(time.Hour))
	for _, bad := range []string{expired, forged} {
		if rec, _ := a.clientCall(bad, "open", deviceBody(phoneB, ""), nil); rec.Code != http.StatusNotFound {
			t.Errorf("open with a bad preview = %d", rec.Code)
		}
	}
	if rec, _ := a.clientCall(pv, "open", deviceBody(phoneB, ""), nil); rec.Code != http.StatusOK {
		t.Errorf("the live preview stopped working: %d", rec.Code)
	}
}
