package auth

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestClientCookie(t *testing.T) {
	c := NewClientCookies("0123456789abcdef0123456789abcdef", false)
	g := [16]byte{1, 2, 3}
	other := [16]byte{4, 5, 6}
	now := time.Unix(1_800_000_000, 0)
	v := c.Value(g, "4821", now.Add(time.Hour))

	if !c.Valid(v, g, "4821", now) {
		t.Fatal("own cookie not valid")
	}
	for name, ok := range map[string]bool{
		"other gallery":  c.Valid(v, other, "4821", now),
		"new PIN":        c.Valid(v, g, "0000", now),
		"expired":        c.Valid(v, g, "4821", now.Add(2*time.Hour)),
		"other key":      NewClientCookies("another secret key, also 32 chars!", false).Valid(v, g, "4821", now),
		"no dot":         c.Valid("nodot", g, "4821", now),
		"bad expiry":     c.Valid("x."+v, g, "4821", now),
		"later expiry":   c.Valid("1900000000"+v[10:], g, "4821", now),
		"session cookie": c.Valid(NewCookies("0123456789abcdef0123456789abcdef", false).Value(g), g, "4821", now),
	} {
		if ok {
			t.Errorf("%s: accepted", name)
		}
	}

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/client/tok/pin", nil)
	c.Set(rec, req, "/api/client/tok", g, "4821", now)
	ck := rec.Result().Cookies()[0]
	if ck.Name != ClientCookieName || ck.Path != "/api/client/tok" || !ck.HttpOnly || ck.Secure || ck.MaxAge != int(ClientSessionLifetime/time.Second) {
		t.Errorf("cookie = %+v", ck)
	}
	req.AddCookie(ck)
	if !c.Read(req, g, "4821", now) || c.Read(req, other, "4821", now) {
		t.Error("Read")
	}
}
