package chuno

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/fateh999/chuno/internal/auth"
)

const (
	phoneA = "6f1c3a52-8f43-4b0e-9d1e-2b7c1a0e5f11"
	phoneB = "0b9e7d44-2a61-4c3f-8e5d-7a1f9c3b2d22"
)

func deviceBody(device, pin string) string {
	b, _ := json.Marshal(clientRequest{DeviceID: device, PIN: pin})
	return string(b)
}

// tokenOf is the link token in a gallery page's client link.
func tokenOf(t *testing.T, link string) string {
	t.Helper()
	i := strings.LastIndex(link, clientLinkPath)
	if i < 0 {
		t.Fatalf("link %q", link)
	}
	return link[i+len(clientLinkPath):]
}

// clientCall posts to a client link's API and reads the view, if any.
func (a *authTest) clientCall(token, action, body string, ck *http.Cookie) (*httptest.ResponseRecorder, clientView) {
	a.t.Helper()
	rec := a.post(clientAPIPath+token+"/"+action, body, ck)
	var v clientView
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
			a.t.Fatal(err)
		}
	}
	return rec, v
}

func (a *authTest) clientOpen(token, device string, ck *http.Cookie) clientView {
	a.t.Helper()
	rec, v := a.clientCall(token, "open", deviceBody(device, ""), ck)
	if rec.Code != http.StatusOK {
		a.t.Fatalf("open = %d %s", rec.Code, rec.Body.String())
	}
	return v
}

func clientCookieOf(rec *httptest.ResponseRecorder) *http.Cookie {
	for _, c := range rec.Result().Cookies() {
		if c.Name == auth.ClientCookieName {
			return c
		}
	}
	return nil
}

// sharedGallery makes a shared gallery with photos, with the PIN on or off,
// and returns its id, link token and PIN (made by create).
func (a *authTest) sharedGallery(owner *http.Cookie, name string, pin bool) (id, token, code string) {
	a.t.Helper()
	g := a.createGallery(owner, galleryBody(name, func(r *galleryRequest) { r.PIN = pin }))
	a.addPhotos(owner, g.ID, "Haldi", "DSC_2.JPG", "DSC_1.JPG")
	a.addPhotos(owner, g.ID, "Wedding", "W_1.JPG")
	p := a.changeGallery(owner, g.ID, "share")
	var stored *string
	a.mustScan("SELECT pin FROM $schema.galleries WHERE id = $1", []any{g.ID}, &stored)
	if (stored != nil) != pin {
		a.t.Fatalf("pin = %v, want one: %v", stored, pin)
	}
	if stored != nil {
		code = *stored
	}
	return g.ID, tokenOf(a.t, p.Link), code
}

// wrongPIN is a 4-digit guess that isn't pin.
func wrongPIN(pin string, i int) string {
	if g := fmt.Sprintf("%04d", i); g != pin {
		return g
	}
	return fmt.Sprintf("%04d", 9999-i)
}

func TestClientLinkOpen(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	id, token, _ := a.sharedGallery(owner, "Riya & Kabir", false)
	otherID, otherToken, _ := a.sharedGallery(owner, "Sana & Arjun", false)

	for _, tok := range []string{"nope", "AAAAAAAAAAAAAAAAAAAAAA", token + "x"} {
		if rec, _ := a.clientCall(tok, "open", deviceBody(phoneA, ""), nil); rec.Code != http.StatusNotFound || errorOf(rec) != msgNotFound {
			t.Errorf("unknown %q = %d %s", tok, rec.Code, rec.Body.String())
		}
	}
	for _, body := range []string{`{}`, `{"deviceId":"x"}`, `nope`} {
		if rec, _ := a.clientCall(token, "open", body, nil); rec.Code != http.StatusBadRequest {
			t.Errorf("open %s = %d", body, rec.Code)
		}
	}

	v := a.clientOpen(token, phoneA, nil)
	if v.State != clientOpen || v.Name != "Riya & Kabir" || v.AlbumLimit != 300 || v.Photos != 3 || v.Returning ||
		v.DaysLeft == nil || *v.DaysLeft != 15 || v.Picks == nil || *v.Picks != 0 || !v.Watermark {
		t.Errorf("view = %+v", v)
	}
	if len(v.Functions) != 2 || v.Functions[0].Name != "Haldi" || v.Functions[0].Photos != 2 || v.Functions[1].Name != "Wedding" {
		t.Errorf("functions = %+v", v.Functions)
	}
	// The cover is the first function's first photo, signed on the bucket.
	u, err := url.Parse(v.Cover.URL)
	if err != nil || u.Host != "127.0.0.1:1" || !strings.HasPrefix(u.Path, "/photos/galleries/"+id+"/") ||
		!strings.HasSuffix(u.Path, "/1600.webp") || u.Query().Get("X-Amz-Signature") == "" {
		t.Errorf("cover = %+v", v.Cover)
	}

	// Each phone counts once on the gallery page.
	if n := a.galleryPage(owner, id).Devices; n != 1 {
		t.Errorf("devices = %d, want 1", n)
	}
	a.clientOpen(token, phoneA, nil)
	if n := a.galleryPage(owner, id).Devices; n != 1 {
		t.Errorf("same phone again: devices = %d", n)
	}
	a.clientOpen(token, phoneB, nil)
	if n := a.galleryPage(owner, id).Devices; n != 2 {
		t.Errorf("new phone: devices = %d", n)
	}
	// Another gallery's count is its own.
	if n := a.galleryPage(owner, otherID).Devices; n != 0 {
		t.Errorf("other gallery devices = %d", n)
	}
	if ov := a.clientOpen(otherToken, phoneA, nil); ov.Name != "Sana & Arjun" || ov.Returning {
		t.Errorf("other view = %+v", ov)
	}

	// After Start selecting, the phone is a returning one.
	if rec, _ := a.clientCall(token, "start", deviceBody(phoneA, ""), nil); rec.Code != http.StatusNoContent {
		t.Fatalf("start = %d %s", rec.Code, rec.Body.String())
	}
	if !a.clientOpen(token, phoneA, nil).Returning {
		t.Error("phone A should be returning")
	}
	if a.clientOpen(token, phoneB, nil).Returning || a.clientOpen(otherToken, phoneA, nil).Returning {
		t.Error("returning leaks to another phone or gallery")
	}
}

func TestClientLinkPIN(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	id, token, pin := a.sharedGallery(owner, "Riya & Kabir", true)
	twinID, twinToken, _ := a.sharedGallery(owner, "Sana & Arjun", true)
	// The twin gets the same PIN, to show the cookie is for one gallery.
	a.exec("UPDATE $schema.galleries SET pin = $1 WHERE id = $2", pin, twinID)

	// Before the PIN the phone learns nothing about the photos.
	rec, v := a.clientCall(token, "open", deviceBody(phoneA, ""), nil)
	for _, key := range []string{`"photos"`, `"functions"`, `"cover"`, `"picks"`, `"returning"`, `"watermark"`} {
		if strings.Contains(rec.Body.String(), key) {
			t.Errorf("locked view has %s: %s", key, rec.Body.String())
		}
	}
	if v.State != clientPIN || v.Name != "Riya & Kabir" || v.AlbumLimit != 300 {
		t.Errorf("locked view = %+v", v)
	}
	if rec, _ := a.clientCall(token, "start", deviceBody(phoneA, ""), nil); rec.Code != http.StatusForbidden {
		t.Errorf("start locked = %d", rec.Code)
	}
	if n := a.galleryPage(owner, id).Devices; n != 0 {
		t.Errorf("a locked phone counted: %d", n)
	}

	if rec, _ := a.clientCall(token, "pin", deviceBody(phoneA, wrongPIN(pin, 1234)), nil); rec.Code != http.StatusForbidden || errorOf(rec) != msgWrongPIN {
		t.Errorf("wrong PIN = %d %s", rec.Code, rec.Body.String())
	}
	if rec, _ := a.clientCall(token, "pin", deviceBody(phoneA, ""), nil); rec.Code != http.StatusForbidden {
		t.Errorf("empty PIN = %d", rec.Code)
	}
	rec, v = a.clientCall(token, "pin", deviceBody(phoneA, pin), nil)
	ck := clientCookieOf(rec)
	if rec.Code != http.StatusOK || v.State != clientOpen || v.Photos != 3 || ck == nil {
		t.Fatalf("right PIN = %d %s", rec.Code, rec.Body.String())
	}
	if ck.Path != clientAPIPath+token || !ck.HttpOnly || ck.SameSite != http.SameSiteLaxMode || ck.MaxAge <= 0 {
		t.Errorf("cookie = %+v", ck)
	}
	if n := a.galleryPage(owner, id).Devices; n != 1 {
		t.Errorf("devices after PIN = %d", n)
	}
	// The cookie opens this gallery, and only this one, even with the same PIN.
	if v := a.clientOpen(token, phoneA, ck); v.State != clientOpen {
		t.Errorf("with cookie = %s", v.State)
	}
	if v := a.clientOpen(twinToken, phoneA, ck); v.State != clientPIN || v.Photos != 0 {
		t.Errorf("cookie opened another gallery: %+v", v)
	}
	if rec, _ := a.clientCall(token, "start", deviceBody(phoneA, ""), ck); rec.Code != http.StatusNoContent {
		t.Errorf("start with cookie = %d", rec.Code)
	}
	forged := *ck //nolint:gosec // G124: a test copy of the real cookie
	forged.Value = strings.Replace(ck.Value, ".", "0.", 1)
	if v := a.clientOpen(token, phoneA, &forged); v.State != clientPIN {
		t.Errorf("forged cookie = %s", v.State)
	}
	// A new PIN locks phones out again.
	a.exec("UPDATE $schema.galleries SET pin = $1 WHERE id = $2", wrongPIN(pin, 7), id)
	if v := a.clientOpen(token, phoneA, ck); v.State != clientPIN {
		t.Errorf("old cookie after new PIN = %s", v.State)
	}
	// With the PIN switched off, anyone with the link gets in, though the
	// gallery keeps its PIN for when it is turned on again.
	a.exec("UPDATE $schema.galleries SET pin_enabled = false WHERE id = $1", id)
	var kept *string
	a.mustScan("SELECT pin FROM $schema.galleries WHERE id = $1", []any{id}, &kept)
	if kept == nil {
		t.Fatal("PIN dropped when turned off")
	}
	if v := a.clientOpen(token, phoneB, nil); v.State != clientOpen || v.Photos != 3 {
		t.Errorf("PIN off = %+v", v)
	}
	if rec, v := a.clientCall(token, "pin", deviceBody(phoneB, ""), nil); rec.Code != http.StatusOK || v.State != clientOpen || clientCookieOf(rec) != nil {
		t.Errorf("pin call with the PIN off = %d %s", rec.Code, rec.Body.String())
	}
}

func TestClientPINRateLimit(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	_, token, pin := a.sharedGallery(owner, "Riya & Kabir", true)
	try := func(pin string) int {
		rec, _ := a.clientCall(token, "pin", deviceBody(phoneA, pin), nil)
		return rec.Code
	}

	// Per IP: every try counts, even the right PIN once over the limit.
	for i := range auth.PINAttemptsPerIP {
		if code := try(wrongPIN(pin, i)); code != http.StatusForbidden {
			t.Fatalf("try %d = %d", i, code)
		}
	}
	if code := try(pin); code != http.StatusTooManyRequests {
		t.Errorf("over the IP limit = %d", code)
	}

	// Per link: other IPs share the link's limit.
	for i := auth.PINAttemptsPerIP; i < auth.PINAttemptsPerLink; i++ {
		a.ip = fmt.Sprintf("198.51.100.%d:1234", i)
		if code := try(wrongPIN(pin, 1000+i)); code != http.StatusForbidden {
			t.Fatalf("link try %d = %d", i, code)
		}
	}
	a.ip = "203.0.113.9:1234"
	if code := try(pin); code != http.StatusTooManyRequests {
		t.Errorf("over the link limit = %d", code)
	}
}

func TestClientLinkExpiredAndClosed(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	id, token, _ := a.sharedGallery(owner, "Riya & Kabir", false)
	_, pinToken, pin := a.sharedGallery(owner, "Sana & Arjun", true)
	a.exec("UPDATE $schema.galleries SET first_shared_at = now() - interval '40 days'")

	rec, v := a.clientCall(token, "open", deviceBody(phoneA, ""), nil)
	if v.State != clientExpired || v.DaysLeft == nil || *v.DaysLeft != 0 || v.ExpiresAt == nil || v.Picks == nil {
		t.Errorf("expired = %s", rec.Body.String())
	}
	for _, key := range []string{`"photos"`, `"functions"`, `"cover"`, "X-Amz"} {
		if strings.Contains(rec.Body.String(), key) {
			t.Errorf("expired view has %s", key)
		}
	}
	// Expired PIN galleries show the expired screen, but not the picks.
	if rec, v := a.clientCall(pinToken, "open", deviceBody(phoneA, ""), nil); v.State != clientExpired || strings.Contains(rec.Body.String(), `"picks"`) {
		t.Errorf("expired PIN gallery = %s", rec.Body.String())
	}
	if rec, v := a.clientCall(pinToken, "pin", deviceBody(phoneA, pin), nil); v.State != clientExpired || clientCookieOf(rec) != nil {
		t.Errorf("PIN on expired = %d %s", rec.Code, rec.Body.String())
	}
	if rec, v := a.clientCall(token, "start", deviceBody(phoneA, ""), nil); rec.Code != http.StatusOK || v.State != clientExpired {
		t.Errorf("start expired = %d %s", rec.Code, rec.Body.String())
	}
	if n := a.galleryPage(owner, id).Devices; n != 0 {
		t.Errorf("expired link counted a device: %d", n)
	}

	// Extending opens it again.
	a.changeGallery(owner, id, "extend")
	if v := a.clientOpen(token, phoneA, nil); v.State != clientOpen || *v.DaysLeft < 7 || *v.DaysLeft > 8 {
		t.Errorf("extended = %+v", v)
	}

	a.exec("UPDATE $schema.galleries SET status = 'closed' WHERE id = $1", id)
	if rec, v := a.clientCall(token, "open", deviceBody(phoneA, ""), nil); v.State != clientClosed || strings.Contains(rec.Body.String(), `"photos"`) {
		t.Errorf("closed = %s", rec.Body.String())
	}
}

func TestClientLinkDeleted(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	id, token, pin := a.sharedGallery(owner, "Riya & Kabir", true)
	a.exec("UPDATE $schema.galleries SET deleted_at = now() WHERE id = $1", id)
	// A deleted gallery's link answers exactly like one that never existed.
	unknown, _ := a.clientCall("AAAAAAAAAAAAAAAAAAAAAA", "open", deviceBody(phoneA, ""), nil)
	for _, action := range []string{"open", "pin", "start"} {
		rec, _ := a.clientCall(token, action, deviceBody(phoneA, pin), nil)
		if rec.Code != http.StatusNotFound || rec.Body.String() != unknown.Body.String() || clientCookieOf(rec) != nil {
			t.Errorf("%s deleted = %d %s", action, rec.Code, rec.Body.String())
		}
	}
	var devices int
	a.mustScan("SELECT count(*) FROM $schema.client_devices WHERE gallery_id = $1", []any{id}, &devices)
	if devices != 0 {
		t.Errorf("deleted gallery counted %d devices", devices)
	}
}

func TestClientLinkPrivacy(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	token := "k3J9xQ7mPq2aaaaaaaaaaa"
	for _, p := range []string{clientLinkPath + token, clientLinkPath + token + "/privacy", clientAPIPath + token + "/open"} {
		if got := logPath(p); strings.Contains(got, "k3J9") {
			t.Errorf("logPath(%s) = %q", p, got)
		}
	}
	if rec := a.get(clientLinkPath+token, nil); rec.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Errorf("page Referrer-Policy = %q", rec.Header().Get("Referrer-Policy"))
	}
	rec, _ := a.clientCall(token, "open", deviceBody(phoneA, ""), nil)
	if rec.Header().Get("Referrer-Policy") != "no-referrer" || rec.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("API headers = %v", rec.Header())
	}
}

func TestDaysLeft(t *testing.T) {
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	day := 24 * time.Hour
	for _, c := range []struct {
		name    string
		expires time.Time
		want    int
	}{
		{"exactly 15 days", now.Add(15 * day), 15},
		{"database clock a little ahead", now.Add(15*day + 30*time.Second), 15},
		{"more than the skew left over", now.Add(15*day + 2*time.Minute), 16},
		{"half a day", now.Add(day / 2), 1},
		{"under the skew", now.Add(30 * time.Second), 0},
		{"expired", now.Add(-day), 0},
	} {
		if got := daysLeft(c.expires, now); got != c.want {
			t.Errorf("%s: daysLeft = %d, want %d", c.name, got, c.want)
		}
	}
}
