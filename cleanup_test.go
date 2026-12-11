package chuno

import (
	"net/http"
	"testing"
	"time"

	"github.com/fateh999/chuno/internal/db/dbgen"
	"github.com/fateh999/chuno/internal/jobs"
	"github.com/fateh999/chuno/internal/storage"
)

const day = 24 * time.Hour

// datedGallery makes a gallery and sets its status and dates as given; nil
// dates are NULL.
func (a *authTest) datedGallery(owner *http.Cookie, name, status string, shared *time.Time, expiryDays int, submitted *time.Time) string {
	a.t.Helper()
	g := a.createGallery(owner, galleryBody(name, nil))
	a.exec(`UPDATE $schema.galleries SET status = $2, first_shared_at = $3, expiry_days = $4, submitted_at = $5
		WHERE id = $1`, g.ID, status, shared, expiryDays, submitted)
	return g.ID
}

// photosDue is the set of galleries due for cleanup at now.
func (a *authTest) photosDue(now time.Time) map[string]bool {
	a.t.Helper()
	var rows []dbgen.PhotosDueRow
	err := a.db.InSchema(a.ctx, a.schema, func(q *dbgen.Queries) error {
		var err error
		rows, err = q.PhotosDue(a.ctx, dbgen.PhotosDueParams{Now: ts(now), UploadsBefore: ts(now.Add(-storage.PutValidity))})
		return err
	})
	if err != nil {
		a.t.Fatal(err)
	}
	due := map[string]bool{}
	for _, r := range rows {
		due[r.ID.String()] = true
	}
	return due
}

// TestPhotosDueRules checks the two rules with a fake clock: 7 days after
// submit, 14 days after the link expires, whichever comes first.
func TestPhotosDueRules(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	now := time.Now().UTC().Truncate(time.Second)
	at := func(t time.Time) *time.Time { return &t }
	ago := func(d time.Duration) *time.Time { return at(now.Add(-d)) }
	daysAgo := func(n int) *time.Time { return at(now.AddDate(0, 0, -n)) }

	// 7 days after submit, to the second.
	submitted := a.datedGallery(owner, "Submitted 7 days", statusSubmitted, daysAgo(10), 30, ago(7*day))
	// 14 days after the link expired, to the second: shared 44 days ago for 30.
	expired := a.datedGallery(owner, "Expired 14 days", statusShared, daysAgo(44), 30, nil)
	// Whichever comes first: submitted 8 days ago with the link still open,
	// and submitted 2 days ago on a link that ran out 20 days ago.
	bySubmit := a.datedGallery(owner, "By submit", statusSubmitted, daysAgo(9), 30, ago(8*day))
	byExpiry := a.datedGallery(owner, "By expiry", statusSubmitted, daysAgo(40), 20, ago(2*day))
	// Closed galleries follow the same rules.
	closedSent := a.datedGallery(owner, "Closed after submit", statusClosed, daysAgo(9), 30, ago(8*day))
	closedExpired := a.datedGallery(owner, "Closed, expired", statusClosed, daysAgo(30), 15, nil)
	// Not yet: submitted 6 days 23 hours ago; link expired 10 days ago; a
	// draft never shared; a shared link still open.
	soonSent := a.datedGallery(owner, "Submitted 6 days", statusSubmitted, daysAgo(10), 30, ago(7*day-time.Hour))
	soonExpired := a.datedGallery(owner, "Expired 10 days", statusShared, daysAgo(20), 10, nil)
	draft := a.datedGallery(owner, "Draft", statusDraft, nil, 7, nil)
	open := a.datedGallery(owner, "Open", statusShared, daysAgo(2), 7, nil)
	// Due, but already removed, deleted, or with an upload going on.
	removed := a.datedGallery(owner, "Removed", statusSubmitted, daysAgo(9), 30, ago(8*day))
	a.exec(`UPDATE $schema.galleries SET photos_removed_at = $2 WHERE id = $1`, removed, ago(day))
	deleted := a.datedGallery(owner, "Deleted", statusSubmitted, daysAgo(9), 30, ago(8*day))
	a.exec(`UPDATE $schema.galleries SET deleted_at = $2 WHERE id = $1`, deleted, ago(time.Hour))
	uploading := a.datedGallery(owner, "Uploading", statusSubmitted, daysAgo(9), 30, ago(8*day))
	a.exec(`UPDATE $schema.galleries SET last_upload_at = $2 WHERE id = $1`, uploading, ago(time.Minute))

	due := a.photosDue(now)
	for _, id := range []string{submitted, expired, bySubmit, byExpiry, closedSent, closedExpired} {
		if !due[id] {
			t.Errorf("%s not due", id)
		}
	}
	for _, id := range []string{soonSent, soonExpired, draft, open, removed, deleted, uploading} {
		if due[id] {
			t.Errorf("%s due too early", id)
		}
	}
	// The edges: a second before, neither rule has come.
	before := a.photosDue(now.Add(-time.Second))
	if before[submitted] || before[expired] {
		t.Errorf("due a second early: submit %v, expiry %v", before[submitted], before[expired])
	}
	// Later, the ones not due yet come due; a draft never does.
	later := a.photosDue(now.Add(4 * day))
	if !later[soonSent] || !later[soonExpired] || later[draft] || later[open] {
		t.Errorf("4 days later: %v", later)
	}
	if a.photosDue(now.AddDate(1, 0, 0))[draft] {
		t.Error("an unshared draft came due")
	}
	// An upload whose links have all run out no longer holds it back.
	if !a.photosDue(now.Add(storage.PutValidity))[uploading] {
		t.Error("still waiting for an old upload")
	}
}

// TestPhotosDueReopenAndExtend: a reopen clears the submit and an extend
// moves the expiry, so both push the cleanup out.
func TestPhotosDueReopenAndExtend(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	now := time.Now().UTC()
	sent, ago8 := now.AddDate(0, 0, -9), now.Add(-8*day)
	reopened := a.datedGallery(owner, "Reopened", statusSubmitted, &sent, 30, &ago8)
	shared := now.AddDate(0, 0, -30)
	extended := a.datedGallery(owner, "Extended", statusShared, &shared, 15, nil)
	if due := a.photosDue(now); !due[reopened] || !due[extended] {
		t.Fatalf("before: %v", due)
	}

	if p := a.changeGallery(owner, reopened, "reopen"); p.Status != statusShared {
		t.Fatalf("reopen = %s", p.Status)
	}
	p := a.changeGallery(owner, extended, "extend")
	if due := a.photosDue(now); due[reopened] || due[extended] {
		t.Errorf("after reopen and extend: %v", due)
	}
	// The extended link now runs 7 more days; 14 days after that it is due.
	if !a.photosDue(p.ExpiresAt.Add(14 * day))[extended] {
		t.Errorf("extended gallery never due again (expires %v)", p.ExpiresAt)
	}
}

// TestRemovePhotosFromBucket runs the daily job against a real bucket with
// a fake clock: a due gallery's files go and its rows, picks and selection
// stay; another gallery's files stay; a gallery whose bucket fails is not
// marked, doesn't stop the others, and is removed on the retry.
func TestRemovePhotosFromBucket(t *testing.T) {
	s3 := testS3(t)
	a := newAuthTest(t, map[string]string{
		"S3_ENDPOINT": s3.Endpoint, "S3_BUCKET": s3.Bucket, "S3_ACCESS_KEY_ID": s3.AccessKeyID,
		"S3_SECRET_ACCESS_KEY": s3.SecretAccessKey, "STORAGE_PREFIX": "chuno-test/cleanup-" + a8(),
	})
	owner := a.owner()
	sent := a.createGallery(owner, galleryBody("Riya & Kabir", nil))
	kept := a.createGallery(owner, galleryBody("Sana & Arjun", nil))
	broken := a.createGallery(owner, galleryBody("Meera & Dev", nil))
	b, err := a.bucketOf()
	if err != nil {
		t.Fatal(err)
	}
	sentKeys, keptKeys, brokenKeys := a.uploadCopies(owner, sent.ID), a.uploadCopies(owner, kept.ID), a.uploadCopies(owner, broken.ID)
	for _, id := range []string{sent.ID, kept.ID, broken.ID} {
		a.changeGallery(owner, id, "share")
	}

	// The family picks a photo and submits today.
	token := tokenOf(t, a.galleryPage(owner, sent.ID).Link)
	a.clientOpen(token, phoneA, nil)
	var photo string
	a.mustScan(`SELECT id::text FROM $schema.photos WHERE gallery_id = $1 ORDER BY filename LIMIT 1`, []any{sent.ID}, &photo)
	a.sendPicks(token, picksBody(phoneA, 0, change(photo, pickPicked, time.Now())), nil)
	a.submit(token, phoneA, nil)
	// The third gallery's link ran out long ago, and its storage now fails.
	a.exec(`UPDATE $schema.galleries SET first_shared_at = now() - interval '40 days', expiry_days = 7 WHERE id = $1`, broken.ID)
	var good, bad string
	a.mustScan(`SELECT storage_config_id::text FROM $schema.galleries WHERE id = $1`, []any{broken.ID}, &good)
	a.mustScan(`INSERT INTO $schema.storage_configs (source, provider, endpoint, region, bucket, prefix, retired_at)
		SELECT source, provider, endpoint, region, 'gone-' || bucket, prefix, now() FROM $schema.storage_configs WHERE id = $1
		RETURNING id::text`, []any{good}, &bad)
	a.exec(`UPDATE $schema.galleries SET storage_config_id = $2 WHERE id = $1`, broken.ID, bad)

	api := &galleriesAPI{storageAPI: newStorageAPI(newAuthAPI(a.cfg, a.db, a.setup, quietLogger), nil)}
	q := jobs.New(a.pool, []string{a.schema}, quietLogger)
	api.cleanupJobs(q)
	enqueue := func() {
		if err := a.db.InSchema(a.ctx, a.schema, func(qs *dbgen.Queries) error {
			return jobs.Enqueue(a.ctx, qs, jobRemovePhotos, struct{}{}, jobs.Options{})
		}); err != nil {
			t.Fatal(err)
		}
	}
	removedAt := func(id string) *time.Time {
		var at *time.Time
		a.mustScan(`SELECT photos_removed_at FROM $schema.galleries WHERE id = $1`, []any{id}, &at)
		return at
	}

	// Six days after the submit, nothing is due but the expired gallery,
	// which fails; the job fails so the queue retries.
	q.Now = func() time.Time { return time.Now().Add(6 * day) }
	enqueue()
	q.RunDue(a.ctx)
	if removedAt(sent.ID) != nil || removedAt(broken.ID) != nil {
		t.Fatal("removed too early, or marked after a failure")
	}
	var lastError *string
	a.mustScan(`SELECT last_error FROM $schema.jobs WHERE kind = $1`, []any{jobRemovePhotos}, &lastError)
	if lastError == nil {
		t.Error("failed job has no error")
	}

	// Eight days after the submit: the sent gallery goes, even though the
	// broken one still fails.
	fake := time.Now().Add(8 * day)
	q.Now = func() time.Time { return fake }
	q.RunDue(a.ctx)
	if at := removedAt(sent.ID); at == nil || !at.Equal(fake.Truncate(time.Microsecond)) {
		t.Errorf("sent gallery removed at %v, want %v", at, fake)
	}
	if removedAt(kept.ID) != nil || removedAt(broken.ID) != nil {
		t.Error("kept or broken gallery marked")
	}
	for _, k := range sentKeys {
		if code := a.objectStatus(b, k); code != http.StatusNotFound {
			t.Errorf("%s after cleanup = %d", k, code)
		}
	}
	for _, k := range append(keptKeys, brokenKeys...) {
		if code := a.objectStatus(b, k); code != http.StatusOK {
			t.Errorf("%s = %d, want kept", k, code)
		}
	}
	var photos, picks int
	a.mustScan(`SELECT (SELECT count(*) FROM $schema.photos WHERE gallery_id = $1),
		(SELECT count(*) FROM $schema.picks WHERE gallery_id = $1 AND status = 'picked')`, []any{sent.ID}, &photos, &picks)
	if photos != 2 || picks != 1 {
		t.Errorf("after cleanup: %d photo rows, %d picks", photos, picks)
	}
	// Removed photos no longer count towards storage.
	if u := a.galleries(owner).Usage; u.Photos != 4 || u.Bytes != 4*(40e3+400e3) {
		t.Errorf("usage = %+v", u)
	}

	// The storage works again, and an earlier run got half the files: the
	// retry removes the rest and marks it.
	a.exec(`UPDATE $schema.galleries SET storage_config_id = $2 WHERE id = $1`, broken.ID, good)
	if err := b.Delete(a.ctx, api.client, brokenKeys[0]); err != nil {
		t.Fatal(err)
	}
	q.Now = func() time.Time { return fake.Add(time.Hour) }
	q.RunDue(a.ctx)
	if removedAt(broken.ID) == nil {
		t.Error("retry didn't mark the broken gallery")
	}
	for _, k := range brokenKeys {
		if code := a.objectStatus(b, k); code != http.StatusNotFound {
			t.Errorf("%s after retry = %d", k, code)
		}
	}
	for _, k := range keptKeys {
		if code := a.objectStatus(b, k); code != http.StatusOK {
			t.Errorf("kept %s after retry = %d", k, code)
		}
	}
	var left int
	a.mustScan(`SELECT count(*) FROM $schema.jobs WHERE kind = $1`, []any{jobRemovePhotos}, &left)
	if left != 0 {
		t.Errorf("%d cleanup jobs left", left)
	}
	// Running again finds nothing to do.
	if err := api.removeDuePhotos(a.ctx, a.schema, fake.Add(day)); err != nil {
		t.Errorf("second run: %v", err)
	}
}
