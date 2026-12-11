package chuno

import (
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/fateh999/chuno/internal/auth"
)

// submit sends the selection as a phone.
func (a *authTest) submit(token, device string, ck *http.Cookie) clientView {
	a.t.Helper()
	rec, v := a.clientCall(token, "submit", deviceBody(device, ""), ck)
	if rec.Code != http.StatusOK {
		a.t.Fatalf("submit = %d %s", rec.Code, rec.Body.String())
	}
	return v
}

// dashboardRow is the gallery's row on the dashboard.
func (a *authTest) dashboardRow(ck *http.Cookie, id string) gallery {
	a.t.Helper()
	for _, g := range a.galleries(ck).Galleries {
		if g.ID == id {
			return g
		}
	}
	a.t.Fatalf("gallery %s not on the dashboard", id)
	return gallery{}
}

func TestSubmitSelection(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	id, token, _ := a.sharedGallery(owner, "Riya & Kabir", false)
	v := a.clientOpen(token, phoneA, nil)
	a.clientOpen(token, phoneB, nil)
	haldi, wedding := v.Functions[0].ID, v.Functions[1].ID

	// Nothing picked yet: nothing to send.
	if rec, _ := a.clientCall(token, "submit", deviceBody(phoneA, ""), nil); rec.Code != http.StatusConflict || errorOf(rec) != msgNothingPicked {
		t.Fatalf("empty submit = %d %s", rec.Code, rec.Body.String())
	}

	page := a.swipePage(token, haldi, 0, nil)
	one, two := page.Photos[0].ID, page.Photos[1].ID
	w := a.swipePage(token, wedding, 0, nil).Photos[0].ID
	t0 := time.Now().Add(-time.Minute)
	a.sendPicks(token, picksBody(phoneA, 40, change(one, pickPicked, t0), change(two, pickMaybe, t0)), nil)
	a.sendPicks(token, picksBody(phoneB, 20, change(w, pickPicked, t0)), nil)
	before := a.galleryPage(owner, id)

	// Phone A sends: it gets Selection sent with the stats.
	v = a.submit(token, phoneA, nil)
	s := v.Submission
	if v.State != clientSubmitted || s == nil || !s.ByThisPhone || *v.Picks != 2 || s.Seen != 3 || s.Seconds != 60 || len(v.Functions) != 0 {
		t.Fatalf("submitted view = %+v, submission %+v", v, s)
	}
	// Sending again changes nothing.
	again := a.submit(token, phoneA, nil)
	if again.State != clientSubmitted || !again.Submission.At.Equal(s.At) {
		t.Errorf("second submit = %+v", again.Submission)
	}

	// Phone B sees Your family already submitted, and can't change picks.
	v = a.clientOpen(token, phoneB, nil)
	if v.State != clientSubmitted || v.Submission.ByThisPhone || *v.Picks != 2 {
		t.Errorf("other phone = %+v", v)
	}
	if rec := a.post(clientAPIPath+token+"/picks", picksBody(phoneB, 0, change(two, pickPicked, time.Now())), nil); rec.Code != http.StatusConflict || errorOf(rec) != msgSubmitted {
		t.Errorf("pick after submit = %d %s", rec.Code, rec.Body.String())
	}
	if rec := a.get(clientAPIPath+token+"/photos?function="+haldi, nil); rec.Code != http.StatusConflict {
		t.Errorf("swipe after submit = %d", rec.Code)
	}
	// It can still look at the selection, and its sync says it was sent.
	if sync := a.syncPicks(token, phoneB, ""); !sync.Submitted || sync.Picks != 2 {
		t.Errorf("sync = %+v", sync)
	}
	if r := a.review(token, "picked", nil); r.Picks != 2 || len(r.Photos) != 2 {
		t.Errorf("review = %+v", r)
	}

	// The dashboard says New until someone opens the gallery page.
	if g := a.dashboardRow(owner, id); g.State != stateSubmitted || !g.New || g.Picks != 2 || g.SubmittedAt == nil {
		t.Errorf("dashboard row = %+v", g)
	}
	p := a.galleryPage(owner, id)
	if !p.New || p.Picks != 2 || p.Submission == nil || p.Submission.Seconds != 60 || len(p.Submission.Latest) != 2 || p.Devices != 2 {
		t.Fatalf("gallery page = %+v, submission %+v", p.gallery, p.Submission)
	}
	if l := p.Submission.Latest[0]; l.URL == "" || l.Width == 0 {
		t.Errorf("latest pick = %+v", l)
	}
	if g := a.dashboardRow(owner, id); g.New {
		t.Error("still New after the gallery page was opened")
	}

	// Only managers can reopen.
	uploader := a.member(owner, "sam@example.com", auth.RoleUploader)
	if rec := a.post("/api/galleries/"+id+"/reopen", "", uploader); rec.Code != http.StatusForbidden {
		t.Errorf("uploader reopen = %d", rec.Code)
	}

	// Reopen: picks kept, phones can change them, the link gets 3 more days.
	p = a.changeGallery(owner, id, "reopen")
	if p.Status != statusShared || p.State != stateInProgress || p.Picks != 2 || p.Submission != nil || p.New {
		t.Errorf("reopened = %+v", p.gallery)
	}
	if got := p.ExpiresAt.Sub(*before.ExpiresAt); got != 72*time.Hour {
		t.Errorf("reopen gave the link %v more", got)
	}
	if v := a.clientOpen(token, phoneB, nil); v.State != clientOpen || *v.Picks != 2 {
		t.Errorf("after reopen = %+v", v)
	}
	a.sendPicks(token, picksBody(phoneB, 0, change(two, pickPicked, time.Now())), nil)
	// Reopening what isn't sent changes nothing.
	if p := a.changeGallery(owner, id, "reopen"); !p.ExpiresAt.Equal(*a.galleryPage(owner, id).ExpiresAt) || p.Status != statusShared {
		t.Errorf("second reopen = %+v", p.gallery)
	}

	// Phone B sends this time: New again, and A now sees the other screen.
	if v := a.submit(token, phoneB, nil); !v.Submission.ByThisPhone || *v.Picks != 3 {
		t.Errorf("resubmit = %+v", v)
	}
	if g := a.dashboardRow(owner, id); !g.New {
		t.Error("a new submit isn't New")
	}
	if v := a.clientOpen(token, phoneA, nil); v.Submission.ByThisPhone {
		t.Error("phone A sees Selection sent for B's submit")
	}
}

func TestSubmitAtOnce(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	_, token, _ := a.sharedGallery(owner, "Riya & Kabir", false)
	v := a.clientOpen(token, phoneA, nil)
	one := a.swipePage(token, v.Functions[0].ID, 0, nil).Photos[0].ID
	a.sendPicks(token, picksBody(phoneA, 0, change(one, pickPicked, time.Now())), nil)

	// Two phones press Send together: both get the sent selection.
	var wg sync.WaitGroup
	codes := make([]int, 2)
	for i, phone := range []string{phoneA, phoneB} {
		wg.Go(func() {
			rec := a.post(clientAPIPath+token+"/submit", deviceBody(phone, ""), nil)
			codes[i] = rec.Code
		})
	}
	wg.Wait()
	if codes[0] != http.StatusOK || codes[1] != http.StatusOK {
		t.Errorf("codes = %v", codes)
	}
	var by string
	a.mustScan("SELECT submitted_device_id::text FROM $schema.galleries", nil, &by)
	if by != phoneA && by != phoneB {
		t.Errorf("sent by %q", by)
	}
}

func TestSubmitNeedsPIN(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	_, token, _ := a.sharedGallery(owner, "Riya & Kabir", true)
	if rec, _ := a.clientCall(token, "submit", deviceBody(phoneA, ""), nil); rec.Code != http.StatusForbidden {
		t.Errorf("submit without PIN = %d", rec.Code)
	}
	if v := a.clientOpen(token, phoneA, nil); v.State != clientPIN || v.Submission != nil {
		t.Errorf("locked view = %+v", v)
	}
}
