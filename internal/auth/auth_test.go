package auth

import (
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestPasswordHash(t *testing.T) {
	hash, err := HashPassword("correct horse battery")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(hash, "$argon2id$v=19$m=65536,t=3,p=4$") {
		t.Errorf("hash = %q", hash)
	}
	again, _ := HashPassword("correct horse battery")
	if again == hash {
		t.Error("two hashes of one password match: salt not random")
	}
	if ok, err := CheckPassword("correct horse battery", hash); !ok || err != nil {
		t.Errorf("right password: %v %v", ok, err)
	}
	if ok, err := CheckPassword("correct horse batterz", hash); ok || err != nil {
		t.Errorf("wrong password: %v %v", ok, err)
	}
	for _, bad := range []string{"", "plain", "$argon2i$v=19$m=1,t=1,p=1$AA$AA", "$argon2id$v=19$m=0,t=1,p=1$AA$AA", "$argon2id$v=19$m=8,t=1,p=1$!!$AA"} {
		if ok, err := CheckPassword("x", bad); ok || err == nil {
			t.Errorf("CheckPassword(%q) = %v, %v; want error", bad, ok, err)
		}
	}
}

func TestSessionCookie(t *testing.T) {
	c := NewCookies("0123456789abcdef0123456789abcdef", false)
	id := [16]byte{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16}
	v := c.Value(id)
	if got, ok := c.Parse(v); !ok || got != id {
		t.Fatalf("Parse(Value) = %v, %v", got, ok)
	}

	other := NewCookies("another-secret-key-that-is-32-chars!!", false)
	if _, ok := other.Parse(v); ok {
		t.Error("cookie accepted under another SECRET_KEY")
	}
	idPart, sig, _ := strings.Cut(v, ".")
	forged := c.Value([16]byte{9})
	forgedID, _, _ := strings.Cut(forged, ".")
	for _, bad := range []string{"", "x", idPart, idPart + ".", forgedID + "." + sig, v + "x", "AAAA." + sig} {
		if _, ok := c.Parse(bad); ok {
			t.Errorf("Parse(%q) accepted", bad)
		}
	}

	rec := httptest.NewRecorder()
	c.Set(rec, httptest.NewRequest(http.MethodPost, "/", nil), id)
	ck := rec.Result().Cookies()[0]
	if ck.Name != CookieName || !ck.HttpOnly || ck.Secure || ck.SameSite != http.SameSiteLaxMode || ck.Path != "/" || ck.MaxAge != int(SessionLifetime.Seconds()) {
		t.Errorf("cookie = %+v", ck)
	}
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.AddCookie(ck)
	if got, ok := c.Read(req); !ok || got != id {
		t.Error("Read failed")
	}

	rec = httptest.NewRecorder()
	c.Clear(rec, httptest.NewRequest(http.MethodPost, "/", nil))
	if ck := rec.Result().Cookies()[0]; ck.MaxAge >= 0 || ck.Value != "" {
		t.Errorf("cleared cookie = %+v", ck)
	}
}

func TestSecureCookie(t *testing.T) {
	proxied := func() *http.Request {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		r.Header.Set("X-Forwarded-Proto", "https")
		return r
	}
	direct := httptest.NewRequest(http.MethodGet, "/", nil)
	direct.TLS = &tls.ConnectionState{}

	tests := []struct {
		name    string
		r       *http.Request
		trusted bool
		want    bool
	}{
		{"plain http", httptest.NewRequest(http.MethodGet, "/", nil), true, false},
		{"tls", direct, false, true},
		{"forwarded https, trusted proxy", proxied(), true, true},
		{"forwarded https, no trusted proxy", proxied(), false, false},
	}
	for _, tt := range tests {
		rec := httptest.NewRecorder()
		NewCookies("0123456789abcdef0123456789abcdef", tt.trusted).Set(rec, tt.r, [16]byte{1})
		if got := rec.Result().Cookies()[0].Secure; got != tt.want {
			t.Errorf("%s: Secure = %v, want %v", tt.name, got, tt.want)
		}
	}
}

func TestSetupCode(t *testing.T) {
	s := NewSetupCode()
	code := s.String()
	if len(code) != 14 || code[4] != '-' || code[9] != '-' || strings.ContainsAny(code, "01OIL") {
		t.Errorf("code = %q", code)
	}
	if NewSetupCode().String() == code {
		t.Error("two codes match")
	}
	for _, in := range []string{code, strings.ToLower(code), strings.ReplaceAll(code, "-", ""), " " + strings.ReplaceAll(code, "-", " ") + " "} {
		if !s.Check(in) {
			t.Errorf("Check(%q) = false", in)
		}
	}
	for _, in := range []string{"", code[:13], code + "A", "AAAA-AAAA-AAAA"} {
		if s.Check(in) {
			t.Errorf("Check(%q) = true", in)
		}
	}
	if !s.Active() {
		t.Error("new code not active")
	}
	s.Use()
	if s.Active() || s.Check(code) {
		t.Error("used code still works")
	}
	var none *SetupCode
	if none.Active() || none.Check("") {
		t.Error("nil code works")
	}
}

func TestLimiter(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	l := NewLimiter(3, time.Minute)
	l.now = func() time.Time { return now }

	for i := range 3 {
		if ok, _ := l.Allow("1.2.3.4"); !ok {
			t.Fatalf("attempt %d refused", i+1)
		}
	}
	ok, wait := l.Allow("1.2.3.4")
	if ok || wait != time.Minute {
		t.Errorf("4th attempt: ok=%v wait=%v", ok, wait)
	}
	if ok, _ := l.Allow("5.6.7.8"); !ok {
		t.Error("another IP refused")
	}

	now = now.Add(40 * time.Second)
	if ok, wait := l.Allow("1.2.3.4"); ok || wait != 20*time.Second {
		t.Errorf("later in window: ok=%v wait=%v", ok, wait)
	}
	now = now.Add(20 * time.Second)
	if ok, _ := l.Allow("1.2.3.4"); !ok {
		t.Error("new window refused")
	}

	l.Reset("1.2.3.4")
	for range 3 {
		if ok, _ := l.Allow("1.2.3.4"); !ok {
			t.Error("refused after Reset")
		}
	}

	// Old windows are swept, so memory stays bounded.
	now = now.Add(2 * time.Minute)
	l.Allow("9.9.9.9")
	if len(l.hits) != 1 {
		t.Errorf("%d keys after sweep, want 1", len(l.hits))
	}
}
