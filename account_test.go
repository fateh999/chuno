package chuno

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/fateh999/chuno/internal/auth"
)

const (
	uaChromeMac    = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
	uaSafariIPhone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"
)

// postUA posts JSON from a browser with the given User-Agent.
func (a *authTest) postUA(path, body string, ck *http.Cookie, ua string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", ua)
	req.RemoteAddr = a.ip
	if ck != nil {
		req.AddCookie(ck)
	}
	rec := httptest.NewRecorder()
	a.h.ServeHTTP(rec, req)
	return rec
}

// owner sets up the studio from a Mac and returns that device's cookie.
func (a *authTest) owner() *http.Cookie {
	a.t.Helper()
	return sessionCookie(a.t, a.postUA("/api/setup", setupBody(a.setup.String()), nil, uaChromeMac))
}

// login signs the owner in from another device.
func (a *authTest) login(password, ua string) *http.Cookie {
	a.t.Helper()
	b, _ := json.Marshal(loginRequest{Email: "owner@example.com", Password: password}) //nolint:gosec // G117: test credentials
	return sessionCookie(a.t, a.postUA("/api/login", string(b), nil, ua))
}

func (a *authTest) devices(ck *http.Cookie) []device {
	a.t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/api/account/devices", nil)
	req.AddCookie(ck)
	rec := httptest.NewRecorder()
	a.h.ServeHTTP(rec, req)
	var body struct{ Devices []device }
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &body) != nil {
		a.t.Fatalf("GET /api/account/devices = %d %s", rec.Code, rec.Body.String())
	}
	return body.Devices
}

func (a *authTest) signedIn(ck *http.Cookie) bool { return a.session(ck).User != nil }

func TestChangePasswordLogsOutOtherDevices(t *testing.T) {
	a := newAuthTest(t)
	mac := a.owner()
	phone := a.login("a long password", uaSafariIPhone)

	devs := a.devices(mac)
	if len(devs) != 2 {
		t.Fatalf("devices = %+v", devs)
	}
	labels := map[string]bool{}
	for _, d := range devs {
		labels[d.Label] = d.Current
		if d.City != "" || d.LastSeen.IsZero() {
			t.Errorf("device %+v: want no city and a last-seen time", d)
		}
	}
	if cur, ok := labels["Chrome on Mac"]; !ok || !cur {
		t.Errorf("Mac is not this device: %+v", devs)
	}
	if cur, ok := labels["Safari on iPhone"]; !ok || cur {
		t.Errorf("iPhone missing or marked current: %+v", devs)
	}

	if rec := a.post("/api/account/password", `{"currentPassword":"wrong one!!","newPassword":"another long one"}`, mac); rec.Code != http.StatusForbidden || errorOf(rec) != msgWrongPassword {
		t.Errorf("wrong current password: %d %s", rec.Code, rec.Body.String())
	}
	if rec := a.post("/api/account/password", `{"currentPassword":"a long password","newPassword":"short"}`, mac); rec.Code != http.StatusBadRequest || errorOf(rec) != msgShortPass {
		t.Errorf("short new password: %d %s", rec.Code, rec.Body.String())
	}
	if !a.signedIn(phone) {
		t.Fatal("failed attempts logged the phone out")
	}
	if rec := a.post("/api/account/password", `{"currentPassword":"a long password","newPassword":"another long one"}`, nil); rec.Code != http.StatusUnauthorized {
		t.Errorf("signed out: %d", rec.Code)
	}

	if rec := a.post("/api/account/password", `{"currentPassword":"a long password","newPassword":"another long one"}`, mac); rec.Code != http.StatusOK {
		t.Fatalf("change password: %d %s", rec.Code, rec.Body.String())
	}
	if a.signedIn(phone) {
		t.Error("other device still signed in after a password change")
	}
	if !a.signedIn(mac) {
		t.Error("this device was logged out")
	}
	if rec := a.post("/api/login", `{"email":"owner@example.com","password":"a long password"}`, nil); rec.Code != http.StatusUnauthorized {
		t.Errorf("old password still works: %d", rec.Code)
	}
	a.login("another long one", uaSafariIPhone)
}

func TestLogOutDevices(t *testing.T) {
	a := newAuthTest(t)
	mac := a.owner()
	phone := a.login("a long password", uaSafariIPhone)
	tablet := a.login("a long password", "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) Version/17.0 Safari/604.1")

	var phoneID string
	for _, d := range a.devices(mac) {
		if d.Label == "Safari on iPhone" {
			phoneID = d.ID
		}
	}
	if rec := a.post("/api/account/devices/"+phoneID+"/logout", `{}`, mac); rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), `"loggedOut":true`) {
		t.Fatalf("log out phone: %d %s", rec.Code, rec.Body.String())
	}
	if a.signedIn(phone) || !a.signedIn(tablet) || !a.signedIn(mac) {
		t.Error("log out one device ended the wrong sessions")
	}
	if len(a.devices(mac)) != 2 {
		t.Error("logged-out device still listed")
	}
	// Again, or a made-up id: not found.
	for _, id := range []string{phoneID, "00000000-0000-0000-0000-000000000000", "nope"} {
		if rec := a.post("/api/account/devices/"+id+"/logout", `{}`, mac); rec.Code != http.StatusNotFound {
			t.Errorf("log out %q: %d", id, rec.Code)
		}
	}

	if rec := a.post("/api/account/devices/logout-others", `{}`, mac); rec.Code != http.StatusOK {
		t.Fatalf("log out others: %d %s", rec.Code, rec.Body.String())
	}
	if a.signedIn(tablet) || !a.signedIn(mac) {
		t.Error("log out all others ended the wrong sessions")
	}
	devs := a.devices(mac)
	if len(devs) != 1 || !devs[0].Current {
		t.Fatalf("devices after log out others = %+v", devs)
	}

	// Logging out this device from the list clears its cookie.
	rec := a.post("/api/account/devices/"+devs[0].ID+"/logout", `{}`, mac)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"loggedOut":true`) || rec.Result().Cookies()[0].MaxAge >= 0 {
		t.Errorf("log out this device: %d %s", rec.Code, rec.Body.String())
	}
	if a.signedIn(mac) {
		t.Error("this device still signed in")
	}
}

func TestUpdateProfile(t *testing.T) {
	a := newAuthTest(t)
	mac := a.owner()
	if rec := a.post("/api/account/profile", `{"name":" ","email":"owner@example.com"}`, mac); rec.Code != http.StatusBadRequest || errorOf(rec) != msgNoName {
		t.Errorf("no name: %d %s", rec.Code, rec.Body.String())
	}
	if rec := a.post("/api/account/profile", `{"name":"Asha","email":"nope"}`, mac); rec.Code != http.StatusBadRequest || errorOf(rec) != msgBadEmail {
		t.Errorf("bad email: %d %s", rec.Code, rec.Body.String())
	}
	if rec := a.post("/api/account/profile", `{"name":"Asha Rao","email":"asha@example.com"}`, mac); rec.Code != http.StatusOK {
		t.Fatalf("update: %d %s", rec.Code, rec.Body.String())
	}
	if u := a.session(mac).User; u == nil || u.Name != "Asha Rao" || u.Email != "asha@example.com" {
		t.Errorf("after update user = %+v", u)
	}
	// Another account's email is refused.
	_, err := a.pool.Exec(a.ctx, "INSERT INTO "+pgx.Identifier{a.schema, "users"}.Sanitize()+" (name, email, password_hash, role) VALUES ('M', 'member@example.com', 'x', 'member')")
	if err != nil {
		t.Fatal(err)
	}
	if rec := a.post("/api/account/profile", `{"name":"Asha","email":"Member@example.com"}`, mac); rec.Code != http.StatusConflict || errorOf(rec) != msgEmailTaken {
		t.Errorf("taken email: %d %s", rec.Code, rec.Body.String())
	}
}

// recoveryCodes returns the setup codes owner recovery printed to the logs.
func (a *authTest) recoveryCodes() []string {
	var codes []string
	for line := range strings.SplitSeq(a.logs.String(), "\n") {
		var entry struct {
			Msg  string `json:"msg"`
			Code string `json:"setup_code"`
		}
		if json.Unmarshal([]byte(line), &entry) == nil && strings.HasPrefix(entry.Msg, "owner recovery:") {
			codes = append(codes, entry.Code)
		}
	}
	return codes
}

func recoverBody(code, password string) string {
	b, _ := json.Marshal(recoverRequest{Code: code, Password: password}) //nolint:gosec // G117: test credentials
	return string(b)
}

func TestOwnerRecovery(t *testing.T) {
	a := newAuthTest(t)

	// Before there is an owner the answer is the same, but no code is made.
	if rec := a.post("/api/recover/request", `{}`, nil); rec.Code != http.StatusOK {
		t.Fatalf("request before setup: %d %s", rec.Code, rec.Body.String())
	}
	if codes := a.recoveryCodes(); len(codes) != 0 {
		t.Fatalf("code printed with no owner: %v", codes)
	}

	mac := a.owner()
	phone := a.login("a long password", uaSafariIPhone)

	// Asking again makes a second code; the first one keeps working, so
	// someone else asking can't cancel the owner's code.
	for range 2 {
		if rec := a.post("/api/recover/request", `{}`, nil); rec.Code != http.StatusOK || rec.Body.String() != "{\"ok\":true}\n" {
			t.Fatalf("request: %d %s", rec.Code, rec.Body.String())
		}
	}
	codes := a.recoveryCodes()
	if len(codes) != 2 || codes[0] == codes[1] || !strings.Contains(a.logs.String(), `"level":"WARN"`) {
		t.Fatalf("codes in the logs = %v", codes)
	}
	old, code := codes[0], codes[1]
	if rec := a.post("/api/recover/check", recoverBody(old, ""), nil); rec.Code != http.StatusOK {
		t.Errorf("earlier code stopped working: %d %s", rec.Code, rec.Body.String())
	}
	if rec := a.post("/api/recover/check", recoverBody(strings.ToLower(code), ""), nil); rec.Code != http.StatusOK {
		t.Errorf("check code: %d %s", rec.Code, rec.Body.String())
	}
	if rec := a.post("/api/recover", recoverBody("AAAA-AAAA-AAAA", "a new long password"), nil); rec.Code != http.StatusForbidden {
		t.Errorf("wrong code: %d", rec.Code)
	}
	if rec := a.post("/api/recover", recoverBody(code, "short"), nil); rec.Code != http.StatusBadRequest || errorOf(rec) != msgShortPass {
		t.Errorf("short password: %d %s", rec.Code, rec.Body.String())
	}
	if !a.signedIn(mac) || !a.signedIn(phone) {
		t.Fatal("failed recovery logged devices out")
	}

	rec := a.postUA("/api/recover", recoverBody(code, "a new long password"), nil, uaChromeMac)
	if rec.Code != http.StatusOK {
		t.Fatalf("recover: %d %s", rec.Code, rec.Body.String())
	}
	here := sessionCookie(t, rec)
	if a.signedIn(mac) || a.signedIn(phone) {
		t.Error("recovery left old sessions signed in")
	}
	if !a.signedIn(here) || len(a.devices(here)) != 1 {
		t.Error("recovery didn't sign this device in")
	}
	a.login("a new long password", uaSafariIPhone)

	// The code works once, and recovering ends the other waiting code too.
	if rec := a.post("/api/recover", recoverBody(code, "yet another password"), nil); rec.Code != http.StatusForbidden || errorOf(rec) != msgWrongRecovery {
		t.Errorf("code used twice: %d %s", rec.Code, rec.Body.String())
	}
	if rec := a.post("/api/recover/check", recoverBody(old, ""), nil); rec.Code != http.StatusForbidden || errorOf(rec) != msgWrongRecovery {
		t.Errorf("other code still works after recovery: %d %s", rec.Code, rec.Body.String())
	}

	// A code expires after 15 minutes.
	if rec := a.post("/api/recover/request", `{}`, nil); rec.Code != http.StatusOK {
		t.Fatal(rec.Code)
	}
	codes = a.recoveryCodes()
	late := codes[len(codes)-1]
	if rec := a.post("/api/recover/check", recoverBody(late, ""), nil); rec.Code != http.StatusOK {
		t.Fatalf("fresh code: %d", rec.Code)
	}
	// Made 16 minutes ago.
	_, err := a.pool.Exec(a.ctx, "UPDATE "+pgx.Identifier{a.schema, "recovery_codes"}.Sanitize()+
		" SET created_at = created_at - interval '16 minutes', expires_at = expires_at - interval '16 minutes' WHERE used_at IS NULL")
	if err != nil {
		t.Fatal(err)
	}
	if rec := a.post("/api/recover", recoverBody(late, "yet another password"), nil); rec.Code != http.StatusForbidden || errorOf(rec) != msgWrongRecovery {
		t.Errorf("expired code: %d %s", rec.Code, rec.Body.String())
	}
}

// Requests stop making codes once maxLiveRecoveryCodes are waiting, but
// the ones already printed keep working.
func TestRecoveryCodeCap(t *testing.T) {
	a := newAuthTest(t)
	a.owner()
	for i := range maxLiveRecoveryCodes + 3 {
		a.ip = "10.0." + strconv.Itoa(i) + ".1:4000" // many addresses, past the per-IP limit
		if rec := a.post("/api/recover/request", `{}`, nil); rec.Code != http.StatusOK {
			t.Fatalf("request %d: %d %s", i, rec.Code, rec.Body.String())
		}
	}
	codes := a.recoveryCodes()
	if len(codes) != maxLiveRecoveryCodes {
		t.Fatalf("printed %d codes, want %d", len(codes), maxLiveRecoveryCodes)
	}
	if !strings.Contains(a.logs.String(), "codes are already waiting") {
		t.Error("cap not logged")
	}
	a.ip = "10.1.0.1:4000"
	if rec := a.post("/api/recover/check", recoverBody(codes[0], ""), nil); rec.Code != http.StatusOK {
		t.Errorf("first code stopped working: %d %s", rec.Code, rec.Body.String())
	}
}

func TestRecoveryRateLimit(t *testing.T) {
	a := newAuthTest(t)
	a.owner()
	for i := range auth.LoginAttempts {
		if rec := a.post("/api/recover/check", recoverBody("AAAA-AAAA-AAAA", ""), nil); rec.Code != http.StatusForbidden {
			t.Fatalf("attempt %d: %d", i+1, rec.Code)
		}
	}
	for _, path := range []string{"/api/recover/check", "/api/recover", "/api/recover/request", "/api/login"} {
		if rec := a.post(path, recoverBody("AAAA-AAAA-AAAA", "a long password"), nil); rec.Code != http.StatusTooManyRequests {
			t.Errorf("%s over the limit: %d", path, rec.Code)
		}
	}
}

func TestCityFromTrustedProxy(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.Header.Set("CF-IPCity", " Lucknow\x00 ")
	if got := newAuthAPI(testConfig(t, nil), nil, nil, quietLogger).cityOf(req); got != "" {
		t.Errorf("city without TRUSTED_PROXY = %q, want empty", got)
	}
	trusted := newAuthAPI(testConfig(t, map[string]string{"TRUSTED_PROXY": "true"}), nil, nil, quietLogger)
	if got := trusted.cityOf(req); got != "Lucknow" {
		t.Errorf("city = %q, want Lucknow", got)
	}
	req.Header.Set("CF-IPCity", strings.Repeat("é", 100))
	if got := trusted.cityOf(req); len(got) > maxCityLength || !strings.HasPrefix(got, "éé") {
		t.Errorf("long city = %q", got)
	}
}
