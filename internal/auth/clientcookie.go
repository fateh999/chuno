package auth

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// ClientCookieName is the cookie a phone gets after entering a gallery's PIN.
const ClientCookieName = "chuno_client"

// ClientSessionLifetime is how long a phone stays let in after the PIN.
const ClientSessionLifetime = 60 * 24 * time.Hour

// PIN attempts allowed in each window, per client link and per IP. Every
// attempt counts. A link allows more than an IP, so the family's phones
// together get more tries than one stranger.
const (
	PINAttemptsPerIP   = 10
	PINAttemptsPerLink = 30
	PINWindow          = 15 * time.Minute
)

// ClientCookies signs and checks the cookie that lets a phone into one
// PIN-protected gallery. The value is an expiry time and an HMAC-SHA256,
// under a key derived from SECRET_KEY, of that time, the gallery's id and its
// PIN. So the cookie only opens that gallery, and a new PIN locks every phone
// out again. The cookie's path is the gallery's client API, so the browser
// only sends it there.
type ClientCookies struct {
	key          []byte
	trustedProxy bool
}

// NewClientCookies derives the signing key from secretKey.
func NewClientCookies(secretKey string, trustedProxy bool) *ClientCookies {
	m := hmac.New(sha256.New, []byte(secretKey))
	m.Write([]byte("chuno client cookie v1"))
	return &ClientCookies{key: m.Sum(nil), trustedProxy: trustedProxy}
}

func (c *ClientCookies) sign(galleryID [16]byte, pin string, expires int64) []byte {
	m := hmac.New(sha256.New, c.key)
	var b [8]byte
	binary.BigEndian.PutUint64(b[:], uint64(expires)) //nolint:gosec // G115: a Unix time, never negative here
	m.Write(b[:])
	m.Write(galleryID[:])
	m.Write([]byte(pin))
	return m.Sum(nil)
}

// Value is the cookie value for a gallery and its PIN, valid until expires.
func (c *ClientCookies) Value(galleryID [16]byte, pin string, expires time.Time) string {
	e := expires.Unix()
	return strconv.FormatInt(e, 10) + "." + b64url.EncodeToString(c.sign(galleryID, pin, e))
}

// Valid reports whether value lets a phone into the gallery with this PIN at
// time now.
func (c *ClientCookies) Valid(value string, galleryID [16]byte, pin string, now time.Time) bool {
	rawExp, rawSig, ok := strings.Cut(value, ".")
	if !ok {
		return false
	}
	exp, err := strconv.ParseInt(rawExp, 10, 64)
	if err != nil || exp <= now.Unix() {
		return false
	}
	sig, err := b64url.DecodeString(rawSig)
	return err == nil && hmac.Equal(sig, c.sign(galleryID, pin, exp))
}

// Read reports whether the request carries a valid cookie for the gallery.
func (c *ClientCookies) Read(r *http.Request, galleryID [16]byte, pin string, now time.Time) bool {
	ck, err := r.Cookie(ClientCookieName)
	return err == nil && c.Valid(ck.Value, galleryID, pin, now)
}

// Set writes the cookie for a gallery, sent only to requests under path.
func (c *ClientCookies) Set(w http.ResponseWriter, r *http.Request, path string, galleryID [16]byte, pin string, now time.Time) {
	expires := now.Add(ClientSessionLifetime)
	http.SetCookie(w, &http.Cookie{ //nolint:gosec // G124: Secure follows the visitor's scheme, as for sessions
		Name:     ClientCookieName,
		Value:    c.Value(galleryID, pin, expires),
		Path:     path,
		MaxAge:   int(ClientSessionLifetime / time.Second),
		HttpOnly: true,
		Secure:   IsHTTPS(r, c.trustedProxy),
		SameSite: http.SameSiteLaxMode,
	})
}
