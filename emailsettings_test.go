package chuno

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/jobs"
)

func (a *authTest) emailSettings(ck *http.Cookie) emailStatusResponse {
	a.t.Helper()
	rec := a.get("/api/email", ck)
	var st emailStatusResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &st) != nil {
		a.t.Fatalf("GET /api/email = %d %s", rec.Code, rec.Body.String())
	}
	return st
}

func emailBody(from, key, api string) string {
	b, _ := json.Marshal(emailRequest{From: from, APIKey: key, API: api}) //nolint:gosec // G117: test credentials
	return string(b)
}

func (a *authTest) emailFeature() bool {
	a.t.Helper()
	var c clientConfig
	if err := json.Unmarshal(a.get("/api/config", nil).Body.Bytes(), &c); err != nil {
		a.t.Fatal(err)
	}
	return c.Features.Email
}

func TestEmailSettings(t *testing.T) {
	resend, url := newFakeResend(t)
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	if st := a.emailSettings(owner); st.Source != "" || !st.Editable || st.API != "https://api.resend.com" || a.emailFeature() {
		t.Fatalf("at first = %+v", st)
	}
	editor := a.member(owner, "editor@example.com", auth.RoleEditor)
	if rec := a.get("/api/email", editor); rec.Code != http.StatusForbidden {
		t.Fatalf("editor = %d", rec.Code)
	}
	from := "Marigold Studio <photos@marigold.studio>"
	for _, tt := range []struct{ body, field string }{
		{emailBody("photos", "re_secret_key_1234", url), "from"},
		{emailBody(from, "", url), "apiKey"},
		{emailBody(from, "re_secret_key_1234", "api.resend.com"), "api"},
	} {
		rec := a.post("/api/email", tt.body, owner)
		var e apiError
		if rec.Code != http.StatusBadRequest || json.Unmarshal(rec.Body.Bytes(), &e) != nil || e.Field != tt.field {
			t.Errorf("%s = %d %s", tt.field, rec.Code, rec.Body.String())
		}
	}
	if rec := a.post("/api/email/test", "{}", owner); rec.Code != http.StatusConflict || errorOf(rec) != msgEmailOff {
		t.Fatalf("test before setup = %d %s", rec.Code, rec.Body.String())
	}

	rec := a.post("/api/email", emailBody(from, "re_secret_key_1234", url+"/"), owner)
	if rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), "re_secret") {
		t.Fatalf("save = %d %s", rec.Code, rec.Body.String())
	}
	if st := a.emailSettings(owner); st.Source != "app" || st.From != from || st.API != url || st.KeyHint != "1234" || st.Unreadable || !a.emailFeature() {
		t.Fatalf("saved = %+v", st)
	}
	// Saving with no key keeps the saved one.
	if rec := a.post("/api/email", emailBody("Marigold <hello@marigold.studio>", "", url), owner); rec.Code != http.StatusOK {
		t.Fatalf("keep key = %d %s", rec.Code, rec.Body.String())
	}

	rec = a.post("/api/email/test", "{}", owner)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "owner@example.com") {
		t.Fatalf("test = %d %s", rec.Code, rec.Body.String())
	}
	if len(resend.sent) != 1 || resend.sent[0]["subject"] != "Test email from Chuno Photos" || resend.sent[0]["from"] != "Marigold <hello@marigold.studio>" || resend.auths[0] != "Bearer re_secret_key_1234" {
		t.Fatalf("test email = %v %v", resend.sent, resend.auths)
	}

	// Notifications use the page's settings.
	_, token, _ := a.sharedGallery(owner, "Riya & Kabir", false)
	a.pickAndSubmit(token)
	q := jobs.New(a.pool, []string{a.schema}, quietLogger)
	(&galleriesAPI{storageAPI: newStorageAPI(newAuthAPI(a.cfg, a.db, a.setup, quietLogger), nil)}).emailJobs(q)
	q.RunDue(a.ctx)
	if len(resend.sent) != 3 || resend.sent[1]["subject"] != "Riya & Kabir sent their picks" {
		t.Fatalf("after submit = %v", resend.sent)
	}

	// Turned off: nothing is queued.
	if rec := a.send(http.MethodDelete, "/api/email", "", owner); rec.Code != http.StatusOK {
		t.Fatalf("turn off = %d %s", rec.Code, rec.Body.String())
	}
	if st := a.emailSettings(owner); st.Source != "" || a.emailFeature() {
		t.Fatalf("after turning off = %+v", st)
	}
}

func TestEmailSettingsLocked(t *testing.T) {
	_, url := newFakeResend(t)
	// The server settings set email: the page shows them and can't change them.
	a := newAuthTest(t, map[string]string{"RESEND_API_KEY": "re_server", "EMAIL_FROM": "Chuno Photos <notify@chuno.photos>", "RESEND_BASE_URL": url})
	owner := a.owner()
	if st := a.emailSettings(owner); st.Source != "server" || st.Editable || st.From != "Chuno Photos <notify@chuno.photos>" || st.KeyHint != "" {
		t.Fatalf("server = %+v", st)
	}
	if rec := a.post("/api/email", emailBody("a <a@example.com>", "re_mine_12345", url), owner); rec.Code != http.StatusConflict || errorOf(rec) != msgEmailLocked {
		t.Fatalf("save = %d %s", rec.Code, rec.Body.String())
	}
	if rec := a.post("/api/email/test", "{}", owner); rec.Code != http.StatusOK {
		t.Fatalf("test = %d %s", rec.Code, rec.Body.String())
	}

	// EMAIL_SETTINGS_EDITABLE=false with no key: email stays off.
	b := newAuthTest(t, map[string]string{"EMAIL_SETTINGS_EDITABLE": "false"})
	owner = b.owner()
	if st := b.emailSettings(owner); st.Source != "" || st.Editable {
		t.Fatalf("locked off = %+v", st)
	}
	if rec := b.post("/api/email", emailBody("a <a@example.com>", "re_mine_12345", url), owner); rec.Code != http.StatusConflict {
		t.Fatalf("locked save = %d", rec.Code)
	}
}
