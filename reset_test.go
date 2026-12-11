package chuno

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/fateh999/chuno/internal/auth"
)

const memberPassword = "another long password" //nolint:gosec // G101: test credentials

// resetLink makes a reset link for a member as the owner and returns its token.
func (a *authTest) resetLink(owner *http.Cookie, memberID string) (string, resetLinkResponse) {
	a.t.Helper()
	rec := a.post("/api/team/"+memberID+"/reset-link", "", owner)
	var resp resetLinkResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &resp) != nil {
		a.t.Fatalf("reset link: %d %s", rec.Code, rec.Body.String())
	}
	prefix := "http://localhost:8080/reset/"
	if !strings.HasPrefix(resp.Link, prefix) {
		a.t.Fatalf("link = %q", resp.Link)
	}
	return strings.TrimPrefix(resp.Link, prefix), resp
}

func resetBody(token, password string) string {
	b, _ := json.Marshal(resetRequest{Token: token, Password: password}) //nolint:gosec // G117: test credentials
	return string(b)
}

func (a *authTest) loginAs(email, password string) *httptest.ResponseRecorder {
	b, _ := json.Marshal(map[string]string{"email": email, "password": password})
	return a.post("/api/login", string(b), nil)
}

// The issue's demo: the owner sends a reset link, the member sets a new
// password, and their old sessions are gone.
func TestResetLink(t *testing.T) {
	a := newAuthTest(t)
	owner := a.owner()
	oldSession := a.member(owner, "pooja@example.com", auth.RoleEditor)
	otherDevice := sessionCookie(t, a.loginAs("pooja@example.com", memberPassword))
	memberID := a.team(owner).Members[1].ID

	token, resp := a.resetLink(owner, memberID)
	if resp.Name != "Pooja" || time.Until(resp.ExpiresAt) < 47*time.Hour || time.Until(resp.ExpiresAt) > 48*time.Hour {
		t.Errorf("reset link = %+v", resp)
	}
	// Only the hash is stored.
	var stored []byte
	if err := a.pool.QueryRow(a.ctx, "SELECT token_hash FROM "+pgx.Identifier{a.schema}.Sanitize()+".reset_links").Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if want, _ := auth.HashInviteToken(token); !bytes.Equal(stored, want) {
		t.Error("stored token_hash is not the token's hash")
	}
	// Making a link changes nothing yet.
	if !a.signedIn(oldSession) {
		t.Error("making a reset link logged the member out")
	}

	rec := a.post("/api/reset/check", tokenBody(token), nil)
	var info resetInfo
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &info) != nil || info.Email != "pooja@example.com" || info.Name != "Pooja" {
		t.Fatalf("check: %d %s", rec.Code, rec.Body.String())
	}

	if rec := a.post("/api/reset", resetBody(token, "short"), nil); rec.Code != http.StatusBadRequest || errorOf(rec) != msgShortPass {
		t.Errorf("short password: %d %s", rec.Code, rec.Body.String())
	}
	rec = a.post("/api/reset", resetBody(token, "a brand new password"), nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("reset: %d %s", rec.Code, rec.Body.String())
	}
	s := a.session(sessionCookie(t, rec))
	if s.User == nil || s.User.Email != "pooja@example.com" || s.User.Role != auth.RoleEditor {
		t.Errorf("session after reset = %+v", s.User)
	}
	// Every older session is logged out, and API calls with it get 401.
	for _, ck := range []*http.Cookie{oldSession, otherDevice} {
		if a.signedIn(ck) {
			t.Error("old session still works after reset")
		}
		if rec := a.get("/api/account/devices", ck); rec.Code != http.StatusUnauthorized {
			t.Errorf("old session: GET /api/account/devices = %d", rec.Code)
		}
	}
	if rec := a.loginAs("pooja@example.com", memberPassword); rec.Code != http.StatusUnauthorized {
		t.Errorf("old password still works: %d", rec.Code)
	}
	if rec := a.loginAs("pooja@example.com", "a brand new password"); rec.Code != http.StatusOK {
		t.Errorf("new password: %d", rec.Code)
	}
	// The owner is untouched.
	if !a.signedIn(owner) {
		t.Error("owner logged out by a member's reset")
	}

	// The link works once.
	if rec := a.post("/api/reset", resetBody(token, "yet another password"), nil); rec.Code != http.StatusNotFound || errorOf(rec) != msgInviteInvalid {
		t.Errorf("second reset: %d %s", rec.Code, rec.Body.String())
	}
	if rec := a.post("/api/reset/check", tokenBody(token), nil); rec.Code != http.StatusNotFound {
		t.Errorf("check after reset: %d", rec.Code)
	}
}

func TestResetLinkInvalid(t *testing.T) {
	a := newAuthTest(t)
	owner := a.owner()
	a.member(owner, "pooja@example.com", auth.RoleEditor)
	tm := a.team(owner)
	ownerID, memberID := tm.Members[0].ID, tm.Members[1].ID

	// No reset link for the owner, or for anyone who isn't a member.
	for _, id := range []string{ownerID, "not-a-uuid", "00000000-0000-0000-0000-000000000000"} {
		if rec := a.post("/api/team/"+id+"/reset-link", "", owner); rec.Code != http.StatusNotFound {
			t.Errorf("reset link for %s: %d", id, rec.Code)
		}
	}

	// A newer link cancels the older one.
	first, _ := a.resetLink(owner, memberID)
	second, _ := a.resetLink(owner, memberID)
	expired, _ := a.resetLink(owner, memberID)
	a.exec("UPDATE $schema.reset_links SET expires_at = now() - interval '1 second' WHERE used_at IS NULL AND revoked_at IS NULL")

	// Replaced, expired, made-up and invite tokens all get the same answer.
	invite, _ := a.invite(owner, "Rohit", "rohit@example.com", auth.RoleEditor)
	for name, token := range map[string]string{
		"replaced": first, "replaced again": second, "expired": expired, "invite token": invite,
		"empty": "", "short": "nope", "made up": strings.Repeat("A", 43),
	} {
		for _, rec := range []*httptest.ResponseRecorder{
			a.post("/api/reset/check", tokenBody(token), nil),
			a.post("/api/reset", resetBody(token, "a brand new password"), nil),
		} {
			if rec.Code != http.StatusNotFound || errorOf(rec) != msgInviteInvalid {
				t.Errorf("%s: %d %s", name, rec.Code, rec.Body.String())
			}
		}
	}
	// A reset token isn't an invite either.
	live, _ := a.resetLink(owner, memberID)
	if rec := a.post("/api/join/check", tokenBody(live), nil); rec.Code != http.StatusNotFound {
		t.Errorf("reset token as invite: %d", rec.Code)
	}

	// Removing the member ends their link.
	if rec := a.post("/api/team/"+memberID+"/remove", "", owner); rec.Code != http.StatusNoContent {
		t.Fatal(rec.Code)
	}
	if rec := a.post("/api/reset/check", tokenBody(live), nil); rec.Code != http.StatusNotFound {
		t.Errorf("removed member's link: %d", rec.Code)
	}
	if rec := a.post("/api/team/"+memberID+"/reset-link", "", owner); rec.Code != http.StatusNotFound {
		t.Errorf("reset link for removed member: %d", rec.Code)
	}
	if rec := a.loginAs("owner@example.com", "a long password"); rec.Code != http.StatusOK {
		t.Errorf("owner login: %d", rec.Code)
	}
}

func TestResetLinkConcurrentUse(t *testing.T) {
	a := newAuthTest(t)
	owner := a.owner()
	a.member(owner, "pooja@example.com", auth.RoleEditor)
	token, _ := a.resetLink(owner, a.team(owner).Members[1].ID)

	const n = 6
	codes := make([]int, n)
	var wg sync.WaitGroup
	for i := range n {
		wg.Go(func() {
			codes[i] = postJSON(a.h, "/api/reset", resetBody(token, fmt.Sprintf("new password %d!", i)), nil).Code
		})
	}
	wg.Wait()
	won := 0
	for _, c := range codes {
		switch c {
		case http.StatusOK:
			won++
		case http.StatusNotFound:
		default:
			t.Errorf("reset status %d", c)
		}
	}
	if won != 1 {
		t.Errorf("%d resets succeeded, want 1 (%v)", won, codes)
	}
}

func TestResetLinkIsOwnerOnly(t *testing.T) {
	a := newAuthTest(t)
	owner := a.owner()
	editor := a.member(owner, "pooja@example.com", auth.RoleEditor)
	tm := a.team(owner)
	ownerID, editorID := tm.Members[0].ID, tm.Members[1].ID
	uploader := a.member(owner, "sameer@example.com", auth.RoleUploader)

	for name, ck := range map[string]*http.Cookie{"editor": editor, "uploader": uploader, "signed out": nil} {
		want := http.StatusForbidden
		if ck == nil {
			want = http.StatusUnauthorized
		}
		for _, id := range []string{ownerID, editorID} {
			if rec := a.post("/api/team/"+id+"/reset-link", "", ck); rec.Code != want {
				t.Errorf("%s for %s: %d, want %d", name, id, rec.Code, want)
			}
		}
	}
	var n int
	if err := a.pool.QueryRow(a.ctx, "SELECT count(*) FROM "+pgx.Identifier{a.schema}.Sanitize()+".reset_links").Scan(&n); err != nil || n != 0 {
		t.Errorf("reset links = %d %v", n, err)
	}
}

func TestResetRateLimit(t *testing.T) {
	a := newAuthTest(t)
	a.ip = "198.51.100.10:999"
	for i := range auth.InviteAttempts {
		if rec := a.post("/api/reset/check", tokenBody("nope"), nil); rec.Code != http.StatusNotFound {
			t.Fatalf("attempt %d: %d", i+1, rec.Code)
		}
	}
	// Invite and reset links share one limit.
	for _, path := range []string{"/api/reset", "/api/join/check"} {
		if rec := a.post(path, resetBody("nope", "a brand new password"), nil); rec.Code != http.StatusTooManyRequests {
			t.Errorf("%s over the limit: %d", path, rec.Code)
		}
	}
}

func TestResetLinkLogs(t *testing.T) {
	a := newAuthTest(t)
	owner := a.owner()
	a.member(owner, "pooja@example.com", auth.RoleEditor)
	token, _ := a.resetLink(owner, a.team(owner).Members[1].ID)
	a.post("/api/reset/check", tokenBody(token), nil)
	a.post("/api/reset", resetBody(token, "a brand new password"), nil)
	if strings.Contains(a.logs.String(), token) {
		t.Error("the token is in the logs")
	}
	if !strings.Contains(a.logs.String(), "member password reset") {
		t.Error("the reset isn't logged")
	}
}

func TestTokenPagesHideToken(t *testing.T) {
	for _, p := range []string{"/join/k3J9xQ7mPq2", "/reset/k3J9xQ7mPq2"} {
		if got := logPath(p); strings.Contains(got, "k3J9") {
			t.Errorf("logPath(%s) = %q", p, got)
		}
	}
	withWebApp(t, fstest.MapFS{"index.html": {Data: []byte("<!doctype html>app")}})
	h := newRouter(testConfig(t, nil), Options{}, nil, nil, quietLogger, nil)
	for _, p := range []string{"/join/k3J9xQ7mPq2", "/reset/k3J9xQ7mPq2"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, p, nil))
		if rec.Code != http.StatusOK || rec.Header().Get("Referrer-Policy") != "no-referrer" {
			t.Errorf("GET %s: %d, Referrer-Policy %q", p, rec.Code, rec.Header().Get("Referrer-Policy"))
		}
	}
}
