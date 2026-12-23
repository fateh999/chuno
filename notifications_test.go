package chuno

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/jobs"
)

func (a *authTest) notificationSettings(ck *http.Cookie) []notificationSetting {
	a.t.Helper()
	rec := a.get("/api/account/notifications", ck)
	var resp notificationsResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &resp) != nil {
		a.t.Fatalf("GET notifications = %d %s", rec.Code, rec.Body.String())
	}
	return resp.Notifications
}

func setNotificationBody(kind string, on bool) string {
	b, _ := json.Marshal(notificationSetting{Kind: kind, On: on})
	return string(b)
}

func TestNotificationSettings(t *testing.T) {
	a := newAuthTest(t)
	owner := a.owner()
	if got := a.notificationSettings(owner); len(got) != 1 || got[0] != (notificationSetting{notifySelectionSent, true}) {
		t.Fatalf("defaults = %+v", got)
	}
	if rec := a.post("/api/account/notifications", setNotificationBody(notifySelectionSent, false), owner); rec.Code != http.StatusOK {
		t.Fatalf("turn off = %d %s", rec.Code, rec.Body.String())
	}
	if got := a.notificationSettings(owner); got[0].On {
		t.Fatalf("after turning off = %+v", got)
	}
	if rec := a.post("/api/account/notifications", setNotificationBody("party", false), owner); rec.Code != http.StatusBadRequest || errorOf(rec) != msgUnknownNotification {
		t.Fatalf("unknown kind = %d %s", rec.Code, rec.Body.String())
	}

	// Uploaders don't look after galleries: nothing for them.
	uploader := a.member(owner, "upload@example.com", auth.RoleUploader)
	if got := a.notificationSettings(uploader); len(got) != 0 {
		t.Fatalf("uploader's = %+v", got)
	}
	if rec := a.post("/api/account/notifications", setNotificationBody(notifySelectionSent, true), uploader); rec.Code != http.StatusBadRequest {
		t.Fatalf("uploader sets = %d", rec.Code)
	}
	if rec := a.get("/api/account/notifications", nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("signed out = %d", rec.Code)
	}
}

// fakeResend records the emails sent to it.
type fakeResend struct {
	mu    sync.Mutex
	sent  []map[string]any
	keys  []string
	auths []string
}

func newFakeResend(t *testing.T) (*fakeResend, string) {
	f := &fakeResend{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var m map[string]any
		_ = json.NewDecoder(r.Body).Decode(&m)
		f.mu.Lock()
		f.sent = append(f.sent, m)
		f.keys = append(f.keys, r.Header.Get("Idempotency-Key"))
		f.auths = append(f.auths, r.Header.Get("Authorization"))
		f.mu.Unlock()
		_, _ = w.Write([]byte(`{"id":"e1"}`))
	}))
	t.Cleanup(srv.Close)
	return f, srv.URL
}

// pickAndSubmit picks one photo on the gallery's link and sends the selection.
func (a *authTest) pickAndSubmit(token string) {
	a.t.Helper()
	v := a.clientOpen(token, phoneA, nil)
	photo := a.swipePage(token, v.Functions[0].ID, 0, nil).Photos[0].ID
	a.sendPicks(token, picksBody(phoneA, 10, change(photo, pickPicked, time.Now().Add(-time.Minute))), nil)
	a.submit(token, phoneA, nil)
}

func TestSelectionSentEmail(t *testing.T) {
	resend, url := newFakeResend(t)
	a := newAuthTest(t, fakeS3, map[string]string{"RESEND_API_KEY": "re_test", "EMAIL_FROM": "Marigold <photos@example.com>", "RESEND_BASE_URL": url})
	owner := a.owner()
	a.member(owner, "editor@example.com", auth.RoleEditor)
	quiet := a.member(owner, "quiet@example.com", auth.RoleEditor)
	a.member(owner, "upload@example.com", auth.RoleUploader)
	a.post("/api/account/notifications", setNotificationBody(notifySelectionSent, false), quiet)
	id, token, _ := a.sharedGallery(owner, "Riya & Kabir", false)
	a.pickAndSubmit(token)

	api := &galleriesAPI{storageAPI: newStorageAPI(newAuthAPI(a.cfg, a.db, a.setup, quietLogger), nil)}
	q := jobs.New(a.pool, []string{a.schema}, quietLogger)
	api.emailJobs(q)
	q.RunDue(a.ctx)
	q.RunDue(a.ctx)

	var to []string
	for _, m := range resend.sent {
		to = append(to, m["to"].([]any)[0].(string))
		if m["subject"] != "Riya & Kabir sent their picks" || m["from"] != "Marigold <photos@example.com>" {
			t.Errorf("email = %v", m)
		}
		text := m["text"].(string)
		if !strings.Contains(text, "Riya & Kabir sent their selection: 1 photo.") || !strings.Contains(text, "http://localhost:8080/galleries/"+id) || !strings.Contains(text, "http://localhost:8080/settings/account") {
			t.Errorf("text = %q", text)
		}
		if html := m["html"].(string); !strings.Contains(html, "Riya &amp; Kabir") {
			t.Errorf("html = %q", html)
		}
	}
	// The owner and the editor who kept it on; once each.
	if strings.Join(to, ",") != "owner@example.com,editor@example.com" {
		t.Fatalf("sent to %v", to)
	}
	if resend.keys[0] == "" || resend.keys[0] == resend.keys[1] {
		t.Errorf("idempotency keys = %v", resend.keys)
	}
}

func TestNoEmailWithoutKey(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	_, token, _ := a.sharedGallery(owner, "Riya & Kabir", false)
	a.pickAndSubmit(token)
	var n int
	a.mustScan(`SELECT count(*) FROM $schema.jobs WHERE kind = $1`, []any{jobSelectionSentEmail}, &n)
	if n != 0 {
		t.Fatalf("%d email jobs without email", n)
	}
	// The settings still work; there's just nothing to send.
	if got := a.notificationSettings(owner); len(got) != 1 {
		t.Fatalf("settings = %+v", got)
	}
}
