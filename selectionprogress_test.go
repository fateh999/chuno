package chuno

import (
	"testing"
	"time"
)

// The gallery page's Selection card while the family picks, from two phones,
// against the database.
func TestSelectionProgress(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()

	// A draft has no card.
	draft := a.createGallery(owner, galleryBody("Draft", nil))
	if p := a.galleryPage(owner, draft.ID); p.Progress != nil {
		t.Errorf("draft progress = %+v", p.Progress)
	}

	// Shared, no one has opened it: Not started, all zero.
	id, token, _ := a.sharedGallery(owner, "Riya & Kabir", false)
	p := a.galleryPage(owner, id)
	if g := p.Progress; p.State != stateNotStarted || g == nil || g.Maybe != 0 || g.Seen != 0 || g.LastActivityAt != nil || len(g.Latest) != 0 {
		t.Fatalf("not started = %s %+v", p.State, g)
	}

	// Two phones pick: A keeps one and puts one in Maybe, B keeps another.
	v := a.clientOpen(token, phoneA, nil)
	a.clientOpen(token, phoneB, nil)
	haldi, wedding := v.Functions[0].ID, v.Functions[1].ID
	page := a.swipePage(token, haldi, 0, nil)
	one, two := page.Photos[0].ID, page.Photos[1].ID
	w := a.swipePage(token, wedding, 0, nil).Photos[0].ID
	t0 := time.Now().Add(-time.Minute)
	a.sendPicks(token, picksBody(phoneA, 30, change(one, pickPicked, t0), change(two, pickMaybe, t0)), nil)
	a.sendPicks(token, picksBody(phoneB, 10, change(w, pickPicked, t0.Add(time.Second))), nil)

	p = a.galleryPage(owner, id)
	g := p.Progress
	if p.State != stateInProgress || g == nil {
		t.Fatalf("in progress = %s %+v", p.State, g)
	}
	var picked, maybe, seen int64
	var last time.Time
	a.mustScan(`SELECT (SELECT count(*) FROM $schema.picks WHERE gallery_id = $1 AND status = 'picked'),
		(SELECT count(*) FROM $schema.picks WHERE gallery_id = $1 AND status = 'maybe'),
		(SELECT count(DISTINCT photo_id) FROM $schema.photo_views WHERE gallery_id = $1),
		(SELECT max(last_seen_at) FROM $schema.client_devices WHERE gallery_id = $1)`, []any{id}, &picked, &maybe, &seen, &last)
	if p.Picks != picked || g.Maybe != maybe || g.Seen != seen || g.LastActivityAt == nil || !g.LastActivityAt.Equal(last.UTC()) {
		t.Errorf("card = %d picks %+v, database = %d picks, %d maybe, %d seen, last %v", p.Picks, g, picked, maybe, seen, last)
	}
	if picked != 2 || maybe != 1 || seen != 3 || p.Photos != 3 || p.Devices != 2 {
		t.Errorf("database = %d picked, %d maybe, %d seen of %d, %d phones", picked, maybe, seen, p.Photos, p.Devices)
	}
	// The dashboard row says the same: In progress · 2 picked.
	if row := a.dashboardRow(owner, id); row.State != stateInProgress || row.Picks != picked {
		t.Errorf("dashboard row = %s %d picks", row.State, row.Picks)
	}
	// Newest pick first, each with its 400 px copy.
	if len(g.Latest) != 2 || g.Latest[0].ID != w || g.Latest[1].ID != one || g.Latest[0].URL == "" || g.Latest[0].Width == 0 {
		t.Errorf("latest = %+v", g.Latest)
	}

	// Once sent, the submitted card takes over.
	a.submit(token, phoneA, nil)
	if p := a.galleryPage(owner, id); p.Progress != nil || p.Submission == nil {
		t.Errorf("after submit: progress %+v, submission %+v", p.Progress, p.Submission)
	}
}
