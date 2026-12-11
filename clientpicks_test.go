package chuno

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

// swipePage reads a page of a function's photos as a phone.
func (a *authTest) swipePage(token, function string, offset int, ck *http.Cookie) swipePhotosResponse {
	a.t.Helper()
	rec := a.get(fmt.Sprintf("%s%s/photos?function=%s&offset=%d", clientAPIPath, token, function, offset), ck)
	var resp swipePhotosResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &resp) != nil {
		a.t.Fatalf("photos = %d %s", rec.Code, rec.Body.String())
	}
	return resp
}

func picksBody(device string, seconds int, changes ...pickChange) string {
	b, _ := json.Marshal(picksRequest{DeviceID: device, Changes: changes, Seconds: seconds})
	return string(b)
}

func change(photo, status string, at time.Time) pickChange {
	return pickChange{PhotoID: photo, Status: status, At: &at}
}

// sendPicks posts changes as a phone and reads the selection.
func (a *authTest) sendPicks(token, body string, ck *http.Cookie) picksResponse {
	a.t.Helper()
	rec := a.post(clientAPIPath+token+"/picks", body, ck)
	var resp picksResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &resp) != nil {
		a.t.Fatalf("picks = %d %s", rec.Code, rec.Body.String())
	}
	return resp
}

func statuses(page swipePhotosResponse) string {
	var s []string
	for _, p := range page.Photos {
		s = append(s, p.Filename+":"+p.Status)
	}
	return strings.Join(s, " ")
}

func TestClientPicks(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	id, token, _ := a.sharedGallery(owner, "Riya & Kabir", false)
	v := a.clientOpen(token, phoneA, nil)
	haldi, wedding := v.Functions[0].ID, v.Functions[1].ID
	if !v.AllowMaybe || *v.Picks != 0 || v.Functions[0].Seen != 0 {
		t.Errorf("new view = %+v", v)
	}

	// Photos come in natural filename order, signed, with their status.
	page := a.swipePage(token, haldi, 0, nil)
	if statuses(page) != "DSC_1.JPG:unseen DSC_2.JPG:unseen" || page.Total != 2 || page.Next != 0 {
		t.Fatalf("photos = %+v", page)
	}
	if p := page.Photos[0]; !strings.Contains(p.URL, "/galleries/"+id+"/") || !strings.Contains(p.URL, "/1600.") || p.Width == 0 {
		t.Errorf("photo = %+v", p)
	}
	one, two := page.Photos[0].ID, page.Photos[1].ID
	w := a.swipePage(token, wedding, 0, nil).Photos[0].ID

	// Keep one, skip one, park one as Maybe.
	t0 := time.Now().Add(-time.Minute)
	sel := a.sendPicks(token, picksBody(phoneA, 30,
		change(one, pickPicked, t0), change(two, pickSkipped, t0.Add(time.Second)), change(w, pickMaybe, t0.Add(2*time.Second))), nil)
	if sel.Picks != 1 || sel.Seen[haldi] != 2 || sel.Seen[wedding] != 1 {
		t.Errorf("selection = %+v", sel)
	}
	if got := statuses(a.swipePage(token, haldi, 0, nil)); got != "DSC_1.JPG:picked DSC_2.JPG:skipped" {
		t.Errorf("after swipes: %s", got)
	}

	// Undo puts the skipped photo back to unseen.
	sel = a.sendPicks(token, picksBody(phoneA, 0, change(two, pickUnseen, t0.Add(3*time.Second))), nil)
	if sel.Seen[haldi] != 1 || sel.Picks != 1 {
		t.Errorf("after undo = %+v", sel)
	}

	// The newest change wins, whichever phone sends it and in whatever order.
	a.sendPicks(token, picksBody(phoneB, 0, change(one, pickSkipped, t0.Add(-time.Hour))), nil)
	if got := statuses(a.swipePage(token, haldi, 0, nil)); got != "DSC_1.JPG:picked DSC_2.JPG:unseen" {
		t.Errorf("an older change won: %s", got)
	}
	a.sendPicks(token, picksBody(phoneB, 0, change(one, pickMaybe, t0.Add(10*time.Second))), nil)
	if got := statuses(a.swipePage(token, haldi, 0, nil)); got != "DSC_1.JPG:maybe DSC_2.JPG:unseen" {
		t.Errorf("a newer change lost: %s", got)
	}
	// A phone whose clock runs ahead can't lock a photo: its change counts as now.
	a.sendPicks(token, picksBody(phoneA, 0, change(two, pickPicked, time.Now().Add(time.Hour))), nil)
	a.sendPicks(token, picksBody(phoneB, 0, pickChange{PhotoID: two, Status: pickSkipped}), nil)
	if got := statuses(a.swipePage(token, haldi, 0, nil)); got != "DSC_1.JPG:maybe DSC_2.JPG:skipped" {
		t.Errorf("future-dated change: %s", got)
	}

	// Reopening the link shows the saved selection.
	v = a.clientOpen(token, phoneA, nil)
	if *v.Picks != 0 || v.Functions[0].Seen != 2 || v.Functions[1].Seen != 1 {
		t.Errorf("reopened view: picks %d, functions %+v", *v.Picks, v.Functions)
	}

	// Stats for the photographer: what each phone swiped and for how long.
	var viewsA, viewsB, secondsA int
	a.mustScan(`SELECT (SELECT count(*) FROM $schema.photo_views WHERE device_id = $1),
		(SELECT count(*) FROM $schema.photo_views WHERE device_id = $2),
		(SELECT active_seconds FROM $schema.client_devices WHERE device_id = $1)`, []any{phoneA, phoneB}, &viewsA, &viewsB, &secondsA)
	if viewsA != 3 || viewsB != 2 || secondsA != 30 {
		t.Errorf("views A %d, B %d, seconds A %d", viewsA, viewsB, secondsA)
	}
	a.sendPicks(token, picksBody(phoneA, 1e6), nil)
	a.mustScan(`SELECT active_seconds FROM $schema.client_devices WHERE device_id = $1`, []any{phoneA}, &secondsA)
	if secondsA != 30+maxActiveSeconds {
		t.Errorf("seconds not capped: %d", secondsA)
	}
}

func TestClientPicksRefused(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	id, token, _ := a.sharedGallery(owner, "Riya & Kabir", false)
	_, otherToken, _ := a.sharedGallery(owner, "Sana & Arjun", false)
	v := a.clientOpen(token, phoneA, nil)
	photo := a.swipePage(token, v.Functions[0].ID, 0, nil).Photos[0].ID
	other := a.clientOpen(otherToken, phoneA, nil)
	otherPhoto := a.swipePage(otherToken, other.Functions[0].ID, 0, nil).Photos[0].ID
	now := time.Now()

	many := make([]pickChange, maxPickChanges+1)
	for i := range many {
		many[i] = change(photo, pickPicked, now)
	}
	for _, tt := range []struct {
		name, body, msg string
	}{
		{"status", picksBody(phoneA, 0, change(photo, "loved", now)), msgBadPick},
		{"photo id", picksBody(phoneA, 0, change("nope", pickPicked, now)), msgBadPick},
		{"too many", picksBody(phoneA, 0, many...), msgBadPick},
		{"device", picksBody("x", 0, change(photo, pickPicked, now)), msgBadDevice},
	} {
		if rec := a.post(clientAPIPath+token+"/picks", tt.body, nil); rec.Code != http.StatusBadRequest || errorOf(rec) != tt.msg {
			t.Errorf("%s = %d %s", tt.name, rec.Code, rec.Body.String())
		}
	}

	// Another gallery's photo changes nothing here or there.
	if sel := a.sendPicks(token, picksBody(phoneA, 0, change(otherPhoto, pickPicked, now)), nil); sel.Picks != 0 {
		t.Errorf("other gallery's photo counted: %+v", sel)
	}
	if got := a.clientOpen(otherToken, phoneA, nil); *got.Picks != 0 {
		t.Errorf("other gallery picks = %d", *got.Picks)
	}

	// Maybe only when the gallery allows it.
	a.exec(`UPDATE $schema.galleries SET allow_maybe = false WHERE id = $1`, id)
	if rec := a.post(clientAPIPath+token+"/picks", picksBody(phoneA, 0, change(photo, pickMaybe, now)), nil); rec.Code != http.StatusBadRequest || errorOf(rec) != msgNoMaybe {
		t.Errorf("maybe when off = %d %s", rec.Code, rec.Body.String())
	}
	if v := a.clientOpen(token, phoneA, nil); v.AllowMaybe {
		t.Error("view says Maybe is allowed")
	}

	// Closed or expired links take no picks and show no photos.
	a.exec(`UPDATE $schema.galleries SET status = 'closed' WHERE id = $1`, id)
	if rec := a.post(clientAPIPath+token+"/picks", picksBody(phoneA, 0, change(photo, pickPicked, now)), nil); rec.Code != http.StatusConflict || errorOf(rec) != msgPicksShut {
		t.Errorf("closed picks = %d %s", rec.Code, rec.Body.String())
	}
	if rec := a.get(clientAPIPath+token+"/photos?function="+v.Functions[0].ID, nil); rec.Code != http.StatusConflict {
		t.Errorf("closed photos = %d", rec.Code)
	}
	if rec := a.get(clientAPIPath+"nope/photos?function="+v.Functions[0].ID, nil); rec.Code != http.StatusNotFound {
		t.Errorf("unknown link photos = %d", rec.Code)
	}
}

func TestClientPicksNeedPIN(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	id, token, pin := a.sharedGallery(owner, "Riya & Kabir", true)
	fn := a.galleryPage(owner, id).Functions[0].ID

	if rec := a.get(clientAPIPath+token+"/photos?function="+fn, nil); rec.Code != http.StatusForbidden || errorOf(rec) != msgNeedPIN {
		t.Errorf("photos before PIN = %d %s", rec.Code, rec.Body.String())
	}
	if rec := a.post(clientAPIPath+token+"/picks", picksBody(phoneA, 0), nil); rec.Code != http.StatusForbidden {
		t.Errorf("picks before PIN = %d", rec.Code)
	}
	rec, _ := a.clientCall(token, "pin", deviceBody(phoneA, pin), nil)
	ck := clientCookieOf(rec)
	page := a.swipePage(token, fn, 0, ck)
	if sel := a.sendPicks(token, picksBody(phoneA, 0, change(page.Photos[0].ID, pickPicked, time.Now())), ck); sel.Picks != 1 {
		t.Errorf("picks with PIN = %+v", sel)
	}
}

func TestSwipePages(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	g := a.createGallery(owner, galleryBody("Riya & Kabir", nil))
	names := make([]string, swipePage+5)
	for i := range names {
		names[i] = fmt.Sprintf("DSC_%d.JPG", i+1)
	}
	a.addPhotos(owner, g.ID, "Haldi", names...)
	token := tokenOf(t, a.changeGallery(owner, g.ID, "share").Link)
	fn := a.clientOpen(token, phoneA, nil).Functions[0].ID

	first := a.swipePage(token, fn, 0, nil)
	if len(first.Photos) != swipePage || first.Total != swipePage+5 || first.Next != swipePage || first.Photos[9].Filename != "DSC_10.JPG" {
		t.Errorf("first page: %d photos, total %d, next %d", len(first.Photos), first.Total, first.Next)
	}
	rest := a.swipePage(token, fn, first.Next, nil)
	if len(rest.Photos) != 5 || rest.Next != 0 || rest.Photos[4].Filename != fmt.Sprintf("DSC_%d.JPG", swipePage+5) {
		t.Errorf("last page: %+v", rest)
	}
}

// syncPicks asks for the selection and changes since a cursor, as a phone.
func (a *authTest) syncPicks(token, device, since string) syncResponse {
	a.t.Helper()
	rec := a.get(clientAPIPath+token+"/picks?device="+device+"&since="+url.QueryEscape(since), nil)
	var resp syncResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &resp) != nil {
		a.t.Fatalf("sync = %d %s", rec.Code, rec.Body.String())
	}
	return resp
}

func TestAlbumLimit(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	id, token, _ := a.sharedGallery(owner, "Riya & Kabir", false)
	a.exec(`UPDATE $schema.galleries SET album_limit = 2 WHERE id = $1`, id)
	v := a.clientOpen(token, phoneA, nil)
	haldi := a.swipePage(token, v.Functions[0].ID, 0, nil).Photos
	one, two := haldi[0].ID, haldi[1].ID
	three := a.swipePage(token, v.Functions[1].ID, 0, nil).Photos[0].ID
	t0 := time.Now().Add(-time.Minute)

	// Three picks for two places: the third is refused and stays unseen.
	sel := a.sendPicks(token, picksBody(phoneA, 0, change(one, pickPicked, t0), change(two, pickPicked, t0), change(three, pickPicked, t0)), nil)
	if sel.Picks != 2 || sel.AlbumLimit != 2 || len(sel.Refused) != 1 || sel.Refused[0] != three {
		t.Fatalf("over the limit: %+v", sel)
	}
	if got := a.swipePage(token, v.Functions[1].ID, 0, nil).Photos[0].Status; got != pickUnseen {
		t.Errorf("refused photo = %s", got)
	}
	// Picking a photo already picked doesn't need a place.
	if sel := a.sendPicks(token, picksBody(phoneB, 0, change(one, pickPicked, t0.Add(time.Second))), nil); sel.Picks != 2 || sel.Refused != nil {
		t.Errorf("re-pick: %+v", sel)
	}
	// Making room in the same request frees a place for the next change.
	sel = a.sendPicks(token, picksBody(phoneA, 0, change(two, pickMaybe, t0.Add(2*time.Second)), change(three, pickPicked, t0.Add(2*time.Second))), nil)
	if sel.Picks != 2 || sel.Refused != nil {
		t.Errorf("swap: %+v", sel)
	}
	// A change that loses to a newer one isn't refused: it just loses.
	sel = a.sendPicks(token, picksBody(phoneB, 0, change(two, pickPicked, t0)), nil)
	if sel.Picks != 2 || sel.Refused != nil {
		t.Errorf("old change: %+v", sel)
	}
}

// Many phones pick the album's last places at the same moment: the limit
// still holds.
func TestAlbumLimitRace(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	g := a.createGallery(owner, galleryBody("Riya & Kabir", nil))
	names := make([]string, 12)
	for i := range names {
		names[i] = fmt.Sprintf("DSC_%d.JPG", i+1)
	}
	a.addPhotos(owner, g.ID, "Haldi", names...)
	token := tokenOf(t, a.changeGallery(owner, g.ID, "share").Link)
	a.exec(`UPDATE $schema.galleries SET album_limit = 3 WHERE id = $1`, g.ID)
	photos := a.swipePage(token, a.clientOpen(token, phoneA, nil).Functions[0].ID, 0, nil).Photos

	for round := range 3 {
		a.exec(`DELETE FROM $schema.picks`)
		var wg sync.WaitGroup
		codes := make([]int, len(photos))
		refused := make([]int, len(photos))
		for i, p := range photos {
			wg.Go(func() {
				device := fmt.Sprintf("00000000-0000-4000-8000-%012d", i)
				rec := a.post(clientAPIPath+token+"/picks", picksBody(device, 0, change(p.ID, pickPicked, time.Now().Add(-time.Second))), nil)
				var resp picksResponse
				_ = json.Unmarshal(rec.Body.Bytes(), &resp)
				codes[i], refused[i] = rec.Code, len(resp.Refused)
			})
		}
		wg.Wait()
		var total int
		for i := range photos {
			if codes[i] != http.StatusOK {
				t.Fatalf("round %d: phone %d got %d", round, i, codes[i])
			}
			total += refused[i]
		}
		var picked int
		a.mustScan(`SELECT count(*) FROM $schema.picks WHERE status = 'picked'`, nil, &picked)
		if picked != 3 || total != len(photos)-3 {
			t.Errorf("round %d: %d picked, %d refused", round, picked, total)
		}
	}
}

func TestPicksSync(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	_, token, _ := a.sharedGallery(owner, "Riya & Kabir", false)
	v := a.clientOpen(token, phoneA, nil)
	a.clientOpen(token, phoneB, nil)
	photos := a.swipePage(token, v.Functions[0].ID, 0, nil).Photos

	// The first ask has no changes, only the selection and a cursor.
	first := a.syncPicks(token, phoneA, "")
	if len(first.Changes) != 0 || first.Cursor == "" || first.Picks != 0 || first.Phones != 0 || first.AlbumLimit == 0 {
		t.Fatalf("first sync = %+v", first)
	}
	// Phones count once they start selecting and while they check in.
	for _, phone := range []string{phoneA, phoneB} {
		if rec, _ := a.clientCall(token, "start", deviceBody(phone, ""), nil); rec.Code != http.StatusNoContent {
			t.Fatalf("start = %d", rec.Code)
		}
	}
	// Phone B picks; phone A sees it on its next ask.
	a.sendPicks(token, picksBody(phoneB, 0, change(photos[0].ID, pickPicked, time.Now().Add(-time.Second))), nil)
	next := a.syncPicks(token, phoneA, first.Cursor)
	if next.Picks != 1 || next.Phones != 2 || len(next.Changes) != 1 || next.Changes[0] != (pickState{PhotoID: photos[0].ID, Status: pickPicked}) {
		t.Errorf("after B picked: %+v", next)
	}
	// A phone quiet for over a minute no longer counts.
	a.exec(`UPDATE $schema.client_devices SET last_seen_at = now() - interval '2 minutes' WHERE device_id = $1`, phoneB)
	if s := a.syncPicks(token, phoneA, next.Cursor); s.Phones != 1 {
		t.Errorf("phones after B left = %d", s.Phones)
	}

	if rec := a.get(clientAPIPath+token+"/picks?device="+phoneA+"&since=yesterday", nil); rec.Code != http.StatusBadRequest {
		t.Errorf("bad cursor = %d", rec.Code)
	}
	if rec := a.get(clientAPIPath+token+"/picks?device=nope", nil); rec.Code != http.StatusBadRequest {
		t.Errorf("bad device = %d", rec.Code)
	}
}
