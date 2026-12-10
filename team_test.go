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
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/fateh999/chuno/internal/auth"
)

func (a *authTest) get(path string, ck *http.Cookie) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, path, nil)
	req.RemoteAddr = a.ip
	if ck != nil {
		req.AddCookie(ck)
	}
	rec := httptest.NewRecorder()
	a.h.ServeHTTP(rec, req)
	return rec
}

// invite makes an invite as the owner and returns the link's token.
func (a *authTest) invite(owner *http.Cookie, name, email, role string) (token string, inv pendingInvite) {
	a.t.Helper()
	body, _ := json.Marshal(inviteRequest{Name: name, Email: email, Role: role})
	rec := a.post("/api/invites", string(body), owner)
	var resp inviteResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &resp) != nil {
		a.t.Fatalf("invite: %d %s", rec.Code, rec.Body.String())
	}
	prefix := "http://localhost:8080/join/"
	if !strings.HasPrefix(resp.Link, prefix) {
		a.t.Fatalf("link = %q", resp.Link)
	}
	return strings.TrimPrefix(resp.Link, prefix), resp.Invite
}

func joinBody(token, name string) string {
	b, _ := json.Marshal(joinRequest{Token: token, Name: name, Password: "another long password"}) //nolint:gosec // G117: test credentials
	return string(b)
}

func tokenBody(token string) string {
	b, _ := json.Marshal(joinCheckRequest{Token: token})
	return string(b)
}

// member invites someone with role and joins as them.
func (a *authTest) member(owner *http.Cookie, email, role string) *http.Cookie {
	a.t.Helper()
	token, _ := a.invite(owner, "Pooja", email, role)
	rec := a.post("/api/join", joinBody(token, "Pooja"), nil)
	if rec.Code != http.StatusOK {
		a.t.Fatalf("join: %d %s", rec.Code, rec.Body.String())
	}
	return sessionCookie(a.t, rec)
}

func (a *authTest) team(ck *http.Cookie) teamResponse {
	a.t.Helper()
	rec := a.get("/api/team", ck)
	var t teamResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &t) != nil {
		a.t.Fatalf("GET /api/team = %d %s", rec.Code, rec.Body.String())
	}
	return t
}

func (a *authTest) exec(sql string, args ...any) {
	a.t.Helper()
	sql = strings.ReplaceAll(sql, "$schema", pgx.Identifier{a.schema}.Sanitize())
	if _, err := a.pool.Exec(a.ctx, sql, args...); err != nil {
		a.t.Fatal(err)
	}
}

func TestInviteAndJoin(t *testing.T) {
	a := newAuthTest(t)
	owner := a.owner()
	if s := a.session(owner); s.Checklist.TeamInvited || len(s.User.Permissions) != 5 {
		t.Errorf("owner before invites: %+v %+v", s.User, s.Checklist)
	}

	token, inv := a.invite(owner, " Pooja ", "pooja@example.com", auth.RoleEditor)
	if inv.Name != "Pooja" || inv.Role != auth.RoleEditor || time.Until(inv.ExpiresAt) < 47*time.Hour || time.Until(inv.ExpiresAt) > 48*time.Hour {
		t.Errorf("invite = %+v", inv)
	}
	if !a.session(owner).Checklist.TeamInvited {
		t.Error("checklist: team not invited after an invite")
	}
	// Only the hash is stored.
	var stored []byte
	if err := a.pool.QueryRow(a.ctx, "SELECT token_hash FROM "+pgx.Identifier{a.schema}.Sanitize()+".invites").Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if want, _ := auth.HashInviteToken(token); !bytes.Equal(stored, want) || bytes.Contains(stored, []byte(token)) {
		t.Error("stored token_hash is not the token's hash")
	}
	if tm := a.team(owner); len(tm.Invites) != 1 || len(tm.Members) != 1 || !tm.Members[0].You {
		t.Errorf("team = %+v", tm)
	}

	// The link shows who it is for.
	rec := a.post("/api/join/check", tokenBody(token), nil)
	var info joinInfo
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &info) != nil || info.Email != "pooja@example.com" || info.Role != auth.RoleEditor || info.Name != "Pooja" {
		t.Fatalf("check: %d %s", rec.Code, rec.Body.String())
	}

	if rec := a.post("/api/join", strings.Replace(joinBody(token, "Pooja"), "another long password", "short", 1), nil); rec.Code != http.StatusBadRequest || errorOf(rec) != msgShortPass {
		t.Errorf("short password: %d %s", rec.Code, rec.Body.String())
	}
	if rec := a.post("/api/join", joinBody(token, "  "), nil); rec.Code != http.StatusBadRequest || errorOf(rec) != msgNoInviteName {
		t.Errorf("no name: %d %s", rec.Code, rec.Body.String())
	}

	rec = a.post("/api/join", joinBody(token, "Pooja S"), nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("join: %d %s", rec.Code, rec.Body.String())
	}
	s := a.session(sessionCookie(t, rec))
	if s.User == nil || s.User.Role != auth.RoleEditor || s.User.Name != "Pooja S" || s.User.Email != "pooja@example.com" ||
		strings.Join(s.User.Permissions, ",") != "galleries.manage,exports.read,photos.upload" {
		t.Errorf("joined session = %+v", s.User)
	}
	// They can log in with the password they chose.
	if rec := a.post("/api/login", `{"email":"pooja@example.com","password":"another long password"}`, nil); rec.Code != http.StatusOK {
		t.Errorf("login after join: %d", rec.Code)
	}

	// The link works once.
	if rec := a.post("/api/join", joinBody(token, "Someone else"), nil); rec.Code != http.StatusNotFound || errorOf(rec) != msgInviteInvalid {
		t.Errorf("second join: %d %s", rec.Code, rec.Body.String())
	}
	if rec := a.post("/api/join/check", tokenBody(token), nil); rec.Code != http.StatusNotFound {
		t.Errorf("check after join: %d", rec.Code)
	}

	tm := a.team(owner)
	if len(tm.Invites) != 0 || len(tm.Members) != 2 || tm.Members[0].Role != auth.RoleOwner || tm.Members[1].Name != "Pooja S" || tm.Members[1].LastActiveAt == nil || tm.Members[1].You {
		t.Errorf("team after join = %+v", tm)
	}

	// Inviting a member's email again is refused.
	body, _ := json.Marshal(inviteRequest{Name: "P", Email: "POOJA@example.com", Role: auth.RoleUploader})
	if rec := a.post("/api/invites", string(body), owner); rec.Code != http.StatusConflict || errorOf(rec) != msgAlreadyMember {
		t.Errorf("invite member again: %d %s", rec.Code, rec.Body.String())
	}
}

func TestInviteValidation(t *testing.T) {
	a := newAuthTest(t)
	owner := a.owner()
	for _, tt := range []struct {
		req   inviteRequest
		field string
	}{
		{inviteRequest{Name: "", Email: "a@example.com", Role: auth.RoleEditor}, "name"},
		{inviteRequest{Name: "A", Email: "not an email", Role: auth.RoleEditor}, "email"},
		{inviteRequest{Name: "A", Email: "a@example.com", Role: auth.RoleOwner}, "role"},
		{inviteRequest{Name: "A", Email: "a@example.com", Role: "admin"}, "role"},
	} {
		body, _ := json.Marshal(tt.req)
		var e apiError
		rec := a.post("/api/invites", string(body), owner)
		_ = json.Unmarshal(rec.Body.Bytes(), &e)
		if rec.Code != http.StatusBadRequest || e.Field != tt.field {
			t.Errorf("%+v: %d %s", tt.req, rec.Code, rec.Body.String())
		}
	}
	// Made-up tokens get the same answer as used ones.
	for _, token := range []string{"", "nope", strings.Repeat("A", 43)} {
		if rec := a.post("/api/join/check", tokenBody(token), nil); rec.Code != http.StatusNotFound || errorOf(rec) != msgInviteInvalid {
			t.Errorf("check %q: %d %s", token, rec.Code, rec.Body.String())
		}
	}
}

func TestInviteConcurrentJoins(t *testing.T) {
	a := newAuthTest(t)
	owner := a.owner()
	token, _ := a.invite(owner, "Pooja", "pooja@example.com", auth.RoleEditor)

	const n = 6
	codes := make([]int, n)
	var wg sync.WaitGroup
	for i := range n {
		wg.Go(func() {
			codes[i] = postJSON(a.h, "/api/join", joinBody(token, fmt.Sprintf("Pooja %d", i)), nil).Code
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
			t.Errorf("join status %d", c)
		}
	}
	if won != 1 {
		t.Errorf("%d joins succeeded, want 1 (%v)", won, codes)
	}
	if tm := a.team(owner); len(tm.Members) != 2 {
		t.Errorf("%d members, want 2", len(tm.Members))
	}
}

func TestInviteExpires(t *testing.T) {
	a := newAuthTest(t)
	owner := a.owner()
	token, _ := a.invite(owner, "Pooja", "pooja@example.com", auth.RoleEditor)
	a.exec("UPDATE $schema.invites SET expires_at = now() - interval '1 second'")

	if rec := a.post("/api/join/check", tokenBody(token), nil); rec.Code != http.StatusNotFound {
		t.Errorf("check expired: %d", rec.Code)
	}
	if rec := a.post("/api/join", joinBody(token, "Pooja"), nil); rec.Code != http.StatusNotFound || errorOf(rec) != msgInviteInvalid {
		t.Errorf("join expired: %d %s", rec.Code, rec.Body.String())
	}
	if tm := a.team(owner); len(tm.Invites) != 0 {
		t.Errorf("expired invite still pending: %+v", tm.Invites)
	}
}

func TestInviteRevoke(t *testing.T) {
	a := newAuthTest(t)
	owner := a.owner()
	token, inv := a.invite(owner, "Pooja", "pooja@example.com", auth.RoleEditor)

	if rec := a.post("/api/invites/"+inv.ID+"/revoke", "", owner); rec.Code != http.StatusNoContent {
		t.Fatalf("revoke: %d %s", rec.Code, rec.Body.String())
	}
	if rec := a.post("/api/join", joinBody(token, "Pooja"), nil); rec.Code != http.StatusNotFound {
		t.Errorf("join revoked: %d", rec.Code)
	}
	if rec := a.post("/api/invites/"+inv.ID+"/revoke", "", owner); rec.Code != http.StatusNotFound {
		t.Errorf("revoke twice: %d", rec.Code)
	}
	if rec := a.post("/api/invites/not-a-uuid/revoke", "", owner); rec.Code != http.StatusNotFound {
		t.Errorf("revoke bad id: %d", rec.Code)
	}

	// A new invite for the same email replaces the pending one.
	first, _ := a.invite(owner, "Pooja", "pooja@example.com", auth.RoleEditor)
	second, _ := a.invite(owner, "Pooja", "Pooja@Example.com", auth.RoleUploader)
	if rec := a.post("/api/join/check", tokenBody(first), nil); rec.Code != http.StatusNotFound {
		t.Errorf("replaced invite still works: %d", rec.Code)
	}
	if tm := a.team(owner); len(tm.Invites) != 1 || tm.Invites[0].Role != auth.RoleUploader {
		t.Errorf("pending = %+v", tm.Invites)
	}
	if rec := a.post("/api/join", joinBody(second, "Pooja"), nil); rec.Code != http.StatusOK {
		t.Errorf("join with the new invite: %d", rec.Code)
	}
}

func TestChangeRoleAndRemove(t *testing.T) {
	a := newAuthTest(t)
	owner := a.owner()
	editor := a.member(owner, "pooja@example.com", auth.RoleEditor)
	tm := a.team(owner)
	ownerID, memberID := tm.Members[0].ID, tm.Members[1].ID

	if rec := a.post("/api/team/"+memberID+"/role", `{"role":"uploader"}`, owner); rec.Code != http.StatusNoContent {
		t.Fatalf("change role: %d %s", rec.Code, rec.Body.String())
	}
	// The change applies to their next request.
	if s := a.session(editor); s.User.Role != auth.RoleUploader || strings.Join(s.User.Permissions, ",") != "photos.upload" {
		t.Errorf("after role change: %+v", s.User)
	}
	if rec := a.post("/api/team/"+memberID+"/role", `{"role":"owner"}`, owner); rec.Code != http.StatusBadRequest {
		t.Errorf("make owner: %d", rec.Code)
	}
	// The owner can't demote or remove themselves.
	if rec := a.post("/api/team/"+ownerID+"/role", `{"role":"editor"}`, owner); rec.Code != http.StatusNotFound {
		t.Errorf("demote owner: %d", rec.Code)
	}
	if rec := a.post("/api/team/"+ownerID+"/remove", "", owner); rec.Code != http.StatusNotFound {
		t.Errorf("remove owner: %d", rec.Code)
	}

	// Removing a member logs them out everywhere.
	other := a.post("/api/login", `{"email":"pooja@example.com","password":"another long password"}`, nil)
	otherDevice := sessionCookie(t, other)
	if rec := a.post("/api/team/"+memberID+"/remove", "", owner); rec.Code != http.StatusNoContent {
		t.Fatalf("remove: %d %s", rec.Code, rec.Body.String())
	}
	for _, ck := range []*http.Cookie{editor, otherDevice} {
		if s := a.session(ck); s.User != nil {
			t.Error("removed member's session still works")
		}
	}
	if rec := a.post("/api/login", `{"email":"pooja@example.com","password":"another long password"}`, nil); rec.Code != http.StatusUnauthorized {
		t.Errorf("removed member logs in: %d", rec.Code)
	}
	if rec := a.post("/api/team/"+memberID+"/remove", "", owner); rec.Code != http.StatusNotFound {
		t.Errorf("remove twice: %d", rec.Code)
	}

	// Still exactly one owner, and the index still guards it.
	var owners int
	if err := a.pool.QueryRow(a.ctx, "SELECT count(*) FROM "+pgx.Identifier{a.schema}.Sanitize()+".users WHERE role = 'owner'").Scan(&owners); err != nil || owners != 1 {
		t.Errorf("owners = %d %v", owners, err)
	}
	if s := a.session(owner); s.User == nil || s.User.Role != auth.RoleOwner {
		t.Errorf("owner session = %+v", s.User)
	}
}

func TestTeamIsOwnerOnly(t *testing.T) {
	a := newAuthTest(t)
	owner := a.owner()
	_, inv := a.invite(owner, "Rohit", "rohit@example.com", auth.RoleEditor)
	ownerID := a.team(owner).Members[0].ID
	editor := a.member(owner, "pooja@example.com", auth.RoleEditor)
	uploader := a.member(owner, "sameer@example.com", auth.RoleUploader)

	for name, ck := range map[string]*http.Cookie{"editor": editor, "uploader": uploader, "signed out": nil} {
		want := http.StatusForbidden
		if ck == nil {
			want = http.StatusUnauthorized
		}
		for _, rec := range []*httptest.ResponseRecorder{
			a.get("/api/team", ck),
			a.post("/api/invites", `{"name":"X","email":"x@example.com","role":"editor"}`, ck),
			a.post("/api/invites/"+inv.ID+"/revoke", "", ck),
			a.post("/api/team/"+ownerID+"/role", `{"role":"uploader"}`, ck),
			a.post("/api/team/"+ownerID+"/remove", "", ck),
		} {
			if rec.Code != want {
				t.Errorf("%s: %d %s, want %d", name, rec.Code, rec.Body.String(), want)
			}
		}
	}
	if tm := a.team(owner); len(tm.Members) != 3 || len(tm.Invites) != 1 {
		t.Errorf("team changed: %+v", tm)
	}
}

func TestInviteRateLimit(t *testing.T) {
	a := newAuthTest(t)
	a.ip = "198.51.100.9:999"
	for i := range auth.InviteAttempts {
		if rec := a.post("/api/join/check", tokenBody("nope"), nil); rec.Code != http.StatusNotFound {
			t.Fatalf("attempt %d: %d", i+1, rec.Code)
		}
	}
	if rec := a.post("/api/join", joinBody("nope", "X"), nil); rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") == "" {
		t.Errorf("over the limit: %d", rec.Code)
	}
	// Logging in has its own limit.
	if rec := a.post("/api/login", `{"email":"x@example.com","password":"y"}`, nil); rec.Code != http.StatusUnauthorized {
		t.Errorf("login after invite limit: %d", rec.Code)
	}
}

func TestLogPathHidesInviteToken(t *testing.T) {
	if got := logPath("/join/k3J9xQ7mPq2"); strings.Contains(got, "k3J9") {
		t.Errorf("logPath = %q", got)
	}
	if got := logPath("/team"); got != "/team" {
		t.Errorf("logPath(/team) = %q", got)
	}
}
