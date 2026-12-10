package auth

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"net/http"
	"strings"
	"time"
)

// CookieName is the session cookie.
const CookieName = "chuno_session"

// SessionLifetime is how long a session lasts without being used.
const SessionLifetime = 30 * 24 * time.Hour

// Cookies signs and checks session cookies. The value is the session's
// database id and an HMAC-SHA256 of it under a key derived from SECRET_KEY,
// so a cookie can't be forged or guessed, and changing SECRET_KEY logs
// everyone out.
type Cookies struct {
	key          []byte
	trustedProxy bool
}

// NewCookies derives the signing key from secretKey.
func NewCookies(secretKey string, trustedProxy bool) *Cookies {
	m := hmac.New(sha256.New, []byte(secretKey))
	m.Write([]byte("chuno session cookie v1"))
	return &Cookies{key: m.Sum(nil), trustedProxy: trustedProxy}
}

var b64url = base64.RawURLEncoding

func (c *Cookies) sign(id []byte) []byte {
	m := hmac.New(sha256.New, c.key)
	m.Write(id)
	return m.Sum(nil)
}

// Value returns the signed cookie value for a session id.
func (c *Cookies) Value(id [16]byte) string {
	return b64url.EncodeToString(id[:]) + "." + b64url.EncodeToString(c.sign(id[:]))
}

// Parse returns the session id in a cookie value, or false if the value is
// not one we signed.
func (c *Cookies) Parse(value string) ([16]byte, bool) {
	var id [16]byte
	rawID, rawSig, ok := strings.Cut(value, ".")
	if !ok {
		return id, false
	}
	idBytes, err := b64url.DecodeString(rawID)
	if err != nil || len(idBytes) != len(id) {
		return id, false
	}
	sig, err := b64url.DecodeString(rawSig)
	if err != nil || !hmac.Equal(sig, c.sign(idBytes)) {
		return id, false
	}
	copy(id[:], idBytes)
	return id, true
}

// Read returns the session id from the request's cookie.
func (c *Cookies) Read(r *http.Request) ([16]byte, bool) {
	ck, err := r.Cookie(CookieName)
	if err != nil {
		return [16]byte{}, false
	}
	return c.Parse(ck.Value)
}

// Set writes the session cookie.
func (c *Cookies) Set(w http.ResponseWriter, r *http.Request, id [16]byte) {
	http.SetCookie(w, c.cookie(r, c.Value(id), int(SessionLifetime/time.Second)))
}

// Clear removes the session cookie.
func (c *Cookies) Clear(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, c.cookie(r, "", -1))
}

func (c *Cookies) cookie(r *http.Request, value string, maxAge int) *http.Cookie {
	// Secure is on whenever the visitor uses HTTPS; plain-HTTP local installs
	// still need the cookie to work.
	return &http.Cookie{ //nolint:gosec // G124: see above
		Name:     CookieName,
		Value:    value,
		Path:     "/",
		MaxAge:   maxAge,
		HttpOnly: true,
		Secure:   IsHTTPS(r, c.trustedProxy),
		SameSite: http.SameSiteLaxMode,
	}
}

// IsHTTPS reports whether the visitor reached us over HTTPS. Behind a
// trusted proxy that is the proxy's X-Forwarded-Proto.
func IsHTTPS(r *http.Request, trustedProxy bool) bool {
	if r.TLS != nil {
		return true
	}
	return trustedProxy && strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
}
