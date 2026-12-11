package chuno

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"
)

// reviewPage reads a page of the review grid as a phone.
func (a *authTest) review(token, filter string, ck *http.Cookie) reviewResponse {
	a.t.Helper()
	rec := a.get(clientAPIPath+token+"/review?filter="+filter, ck)
	var resp reviewResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &resp) != nil {
		a.t.Fatalf("review = %d %s", rec.Code, rec.Body.String())
	}
	return resp
}

func names(photos []reviewPhoto) string {
	var s []string
	for _, p := range photos {
		s = append(s, p.Filename+":"+p.Status)
	}
	return strings.Join(s, " ")
}

func TestClientReview(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	id, token, _ := a.sharedGallery(owner, "Riya & Kabir", false)
	v := a.clientOpen(token, phoneA, nil)
	haldi := a.swipePage(token, v.Functions[0].ID, 0, nil).Photos
	wedding := a.swipePage(token, v.Functions[1].ID, 0, nil).Photos[0]
	t0 := time.Now().Add(-time.Minute)
	a.sendPicks(token, picksBody(phoneA, 0, change(haldi[1].ID, pickPicked, t0), change(wedding.ID, pickMaybe, t0), change(haldi[0].ID, pickSkipped, t0)), nil)

	picked := a.review(token, "picked", nil)
	if names(picked.Photos) != "DSC_2.JPG:picked" || picked.Total != 1 || picked.Picks != 1 || picked.Maybe != 1 || picked.Next != 0 {
		t.Errorf("picked = %+v", picked)
	}
	p := picked.Photos[0]
	if !strings.Contains(p.Thumb, "/400.") || !strings.Contains(p.URL, "/1600.") || p.FunctionID != v.Functions[0].ID || p.Width == 0 {
		t.Errorf("photo = %+v", p)
	}
	if got := names(a.review(token, "maybe", nil).Photos); got != "W_1.JPG:maybe" {
		t.Errorf("maybe = %s", got)
	}
	// All: every photo, by function and then filename.
	if got := names(a.review(token, "all", nil).Photos); got != "DSC_1.JPG:skipped DSC_2.JPG:picked W_1.JPG:maybe" {
		t.Errorf("all = %s", got)
	}
	// An unknown filter shows the picks.
	if got := a.review(token, "nope", nil); got.Total != 1 {
		t.Errorf("unknown filter = %+v", got)
	}

	// Full quality: no link while it's off, or for photos without the copy.
	a.exec(`UPDATE $schema.photos SET key_3000 = replace(key_1600, '/1600.', '/3000.'), bytes_3000 = 900000 WHERE id = $1`, haldi[1].ID)
	if hd := a.review(token, "picked", nil).Photos[0].HDURL; hd != "" {
		t.Errorf("HD while off = %q", hd)
	}
	a.exec(`UPDATE $schema.galleries SET full_quality = true WHERE id = $1`, id)
	if hd := a.review(token, "picked", nil).Photos[0].HDURL; !strings.Contains(hd, "/3000.") {
		t.Errorf("HD = %q", hd)
	}
	swipe := a.swipePage(token, v.Functions[0].ID, 0, nil).Photos
	if swipe[0].HDURL != "" || !strings.Contains(swipe[1].HDURL, "/3000.") {
		t.Errorf("swipe HD = %q, %q", swipe[0].HDURL, swipe[1].HDURL)
	}

	a.exec(`UPDATE $schema.galleries SET status = 'closed' WHERE id = $1`, id)
	if rec := a.get(clientAPIPath+token+"/review", nil); rec.Code != http.StatusConflict {
		t.Errorf("closed = %d", rec.Code)
	}
}

func TestClientReviewNeedsPIN(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	_, token, code := a.sharedGallery(owner, "Riya & Kabir", true)
	if rec := a.get(clientAPIPath+token+"/review", nil); rec.Code != http.StatusForbidden {
		t.Errorf("before PIN = %d", rec.Code)
	}
	rec, _ := a.clientCall(token, "pin", deviceBody(phoneA, code), nil)
	if got := a.review(token, "all", clientCookieOf(rec)); got.Total != 3 {
		t.Errorf("after PIN = %+v", got)
	}
}
