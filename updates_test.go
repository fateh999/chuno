package chuno

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/db/dbgen"
	"github.com/fateh999/chuno/internal/jobs"
	"github.com/fateh999/chuno/internal/version"
)

// fakeReleases is a fake GitHub releases API. Set status and tag before a
// check; hits counts the requests it got.
type fakeReleases struct {
	srv    *httptest.Server
	status atomic.Int32
	tag    atomic.Value
	hits   atomic.Int32
}

func newFakeReleases(t *testing.T) *fakeReleases {
	t.Helper()
	f := &fakeReleases{}
	f.status.Store(http.StatusOK)
	f.tag.Store("v1.4.0")
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.hits.Add(1)
		if r.URL.Path != "/repos/fateh999/chuno/releases/latest" {
			http.NotFound(w, r)
			return
		}
		w.WriteHeader(int(f.status.Load()))
		tag := f.tag.Load().(string)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"tag_name": tag, "html_url": "https://github.com/fateh999/chuno/releases/tag/" + tag,
			"draft": false, "prerelease": false,
		})
	}))
	t.Cleanup(f.srv.Close)
	return f
}

// runningVersion sets the app's version for one test.
func runningVersion(t *testing.T, v string) {
	old := version.Version
	version.Version = v
	t.Cleanup(func() { version.Version = old })
}

// updateTest is an authTest whose update check asks f, running v1.3.2.
func newUpdateTest(t *testing.T, env map[string]string) (*authTest, *fakeReleases) {
	t.Helper()
	runningVersion(t, "v1.3.2")
	f := newFakeReleases(t)
	e := map[string]string{"DEV_RELEASES_API": f.srv.URL}
	for k, v := range env {
		e[k] = v
	}
	return newAuthTest(t, e), f
}

// check runs the update check job once, as the queue would.
func (a *authTest) check() {
	a.t.Helper()
	up := newUpdatesAPI(newAuthAPI(a.cfg, a.db, a.setup, quietLogger))
	if err := up.checkJob(a.ctx, jobs.Job{Kind: jobUpdateCheck, Schema: a.schema}); err != nil {
		a.t.Fatal(err)
	}
}

func (a *authTest) update(ck *http.Cookie) (int, *updateNotice) {
	a.t.Helper()
	rec := a.get("/api/update", ck)
	var resp updateResponse
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			a.t.Fatal(err)
		}
	}
	return rec.Code, resp.Update
}

func TestUpdateNoticeOwnerOnly(t *testing.T) {
	a, _ := newUpdateTest(t, nil)
	owner := a.owner()
	editor := a.withRole("pooja@example.com", auth.RoleEditor)
	uploader := a.withRole("sameer@example.com", auth.RoleUploader)

	if code, n := a.update(owner); code != 200 || n != nil {
		t.Errorf("before any check: %d %+v, want no notice", code, n)
	}
	a.check()
	code, n := a.update(owner)
	want := updateNotice{
		Version: "1.4.0", Current: "1.3.2", Tag: "v1.4.0",
		URL: "https://github.com/fateh999/chuno/releases/tag/v1.4.0", Image: "ghcr.io/fateh999/chuno",
	}
	if code != 200 || n == nil || *n != want {
		t.Fatalf("owner: %d %+v, want %+v", code, n, want)
	}
	// Editors and uploaders get nothing from the API either.
	for who, ck := range map[string]*http.Cookie{"editor": editor, "uploader": uploader} {
		rec := a.get("/api/update", ck)
		if rec.Code != http.StatusForbidden || strings.Contains(rec.Body.String(), "1.4.0") {
			t.Errorf("%s: %d %s, want 403", who, rec.Code, rec.Body.String())
		}
		if rec := a.post("/api/update/dismiss", `{"tag":"v1.4.0"}`, ck); rec.Code != http.StatusForbidden {
			t.Errorf("%s dismiss: %d, want 403", who, rec.Code)
		}
	}
	if code, _ := a.update(nil); code != http.StatusUnauthorized {
		t.Errorf("signed out: %d, want 401", code)
	}
	// Only the owner has the permission the frontend reads.
	if !slices.Contains(a.session(owner).User.Permissions, string(auth.PermUpdatesView)) {
		t.Error("owner should have updates.view")
	}
	for _, ck := range []*http.Cookie{editor, uploader} {
		if slices.Contains(a.session(ck).User.Permissions, string(auth.PermUpdatesView)) {
			t.Error("only the owner should have updates.view")
		}
	}
}

func TestUpdateNoticeVersions(t *testing.T) {
	a, f := newUpdateTest(t, nil)
	owner := a.owner()
	tests := []struct {
		running, latest string
		show            bool
	}{
		{"v1.3.2", "v1.4.0", true},
		{"v1.3.2", "v1.3.2", false},
		{"v1.3.2", "v1.2.0", false},
		{"v1.5.0-rc.1", "v1.5.0", true},
		// Dev builds never show it.
		{"dev", "v1.4.0", false},
		{"v1.3.2-4-g1a2b3c4", "v1.4.0", false},
	}
	for _, tt := range tests {
		f.tag.Store(tt.latest)
		runningVersion(t, tt.running)
		a.h = newAuthTestRouter(a, map[string]string{"DEV_RELEASES_API": f.srv.URL})
		a.check()
		if _, n := a.update(owner); (n != nil) != tt.show {
			t.Errorf("running %s, latest %s: notice %+v, want shown %v", tt.running, tt.latest, n, tt.show)
		}
	}
}

func TestUpdateCheckGitHubAnswers(t *testing.T) {
	a, f := newUpdateTest(t, nil)
	owner := a.owner()
	a.check()
	if _, n := a.update(owner); n == nil {
		t.Fatal("want a notice for v1.4.0")
	}
	// GitHub is down: keep the last answer, without failing the job.
	f.status.Store(http.StatusBadGateway)
	a.check()
	if _, n := a.update(owner); n == nil || n.Version != "1.4.0" {
		t.Errorf("after a failed check: %+v, want the last answer kept", n)
	}
	// 404: no release (a private repo answers this too). No banner.
	f.status.Store(http.StatusNotFound)
	a.check()
	if _, n := a.update(owner); n != nil {
		t.Errorf("after a 404: %+v, want none", n)
	}
}

func TestUpdateCheckUnreachable(t *testing.T) {
	runningVersion(t, "v1.3.2")
	// Nothing listens on port 1.
	a := newAuthTest(t, map[string]string{"DEV_RELEASES_API": "http://127.0.0.1:1"})
	owner := a.owner()
	a.check()
	if code, n := a.update(owner); code != 200 || n != nil {
		t.Errorf("unreachable: %d %+v, want no notice", code, n)
	}
}

func TestUpdateDismiss(t *testing.T) {
	a, f := newUpdateTest(t, nil)
	owner := a.owner()
	a.check()
	if rec := a.post("/api/update/dismiss", `{"tag":"nope"}`, owner); rec.Code != http.StatusBadRequest {
		t.Errorf("bad tag: %d", rec.Code)
	}
	if rec := a.post("/api/update/dismiss", `{"tag":"v1.4.0"}`, owner); rec.Code != http.StatusOK {
		t.Fatalf("dismiss: %d %s", rec.Code, rec.Body.String())
	}
	if _, n := a.update(owner); n != nil {
		t.Errorf("after dismissing: %+v", n)
	}
	// The next check keeps it closed; a newer version shows again.
	a.check()
	if _, n := a.update(owner); n != nil {
		t.Errorf("after the next check: %+v", n)
	}
	f.tag.Store("v1.4.1")
	a.check()
	if _, n := a.update(owner); n == nil || n.Version != "1.4.1" {
		t.Errorf("newer release: %+v, want 1.4.1", n)
	}
}

// With UPDATE_CHECK=false there is no job, no call to GitHub and no notice,
// even with an answer saved from before.
func TestUpdateCheckOff(t *testing.T) {
	a, f := newUpdateTest(t, nil)
	owner := a.owner()
	a.check()
	f.hits.Store(0)

	off := testConfig(t, map[string]string{"DATABASE_URL": a.cfg.DatabaseURL, "DB_SCHEMA": a.schema, "UPDATE_CHECK": "false", "DEV_RELEASES_API": f.srv.URL})
	q := jobs.New(a.pool, []string{a.schema}, quietLogger)
	a.h = newRouter(off, Options{}, a.db, q, quietLogger, a.setup)
	runQueue(t, q, 500*time.Millisecond, func() bool { return false })
	if n := f.hits.Load(); n != 0 {
		t.Errorf("GitHub got %d requests with the check off", n)
	}
	if code, n := a.update(owner); code != 200 || n != nil {
		t.Errorf("check off: %d %+v, want no notice", code, n)
	}
	var count int
	if err := a.db.InSchema(a.ctx, a.schema, func(q *dbgen.Queries) error {
		jobs, err := q.ListJobs(a.ctx)
		for _, j := range jobs {
			if j.Kind == jobUpdateCheck {
				count++
			}
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Errorf("%d update_check jobs with the check off", count)
	}
}

// With it on, the queue runs the check as soon as the app starts.
func TestUpdateCheckJobRuns(t *testing.T) {
	a, f := newUpdateTest(t, nil)
	owner := a.owner()
	q := jobs.New(a.pool, []string{a.schema}, quietLogger)
	a.h = newRouter(a.cfg, Options{}, a.db, q, quietLogger, a.setup)
	runQueue(t, q, 10*time.Second, func() bool {
		var done bool
		_ = a.db.InSchema(a.ctx, a.schema, func(q *dbgen.Queries) error {
			row, err := q.GetUpdateCheck(a.ctx)
			done = err == nil && row.LatestVersion != ""
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			return err
		})
		return done
	})
	if f.hits.Load() != 1 {
		t.Errorf("GitHub got %d requests, want 1", f.hits.Load())
	}
	if _, n := a.update(owner); n == nil {
		t.Error("want a notice after the job ran")
	}
}

// runQueue runs q until done reports true, or for wait at most.
func runQueue(t *testing.T, q *jobs.Queue, wait time.Duration, done func() bool) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	errc := make(chan error, 1)
	go func() { errc <- q.Run(ctx) }()
	for deadline := time.Now().Add(wait); !done() && time.Now().Before(deadline); {
		time.Sleep(20 * time.Millisecond)
	}
	cancel()
	if err := <-errc; err != nil {
		t.Fatal(err)
	}
}
