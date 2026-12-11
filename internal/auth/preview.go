package auth

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
	"strings"
	"time"
)

// PreviewLifetime is how long a "Preview as client" link works.
const PreviewLifetime = time.Hour

// previewPrefix starts every preview token. Client link tokens are base64url,
// which has no ".", so the two can never be mistaken for each other.
const previewPrefix = "preview."

// PreviewTokens signs and checks the short-lived tokens that let the studio
// open a gallery's client link as the family sees it. A token is the
// gallery's id and an expiry time with an HMAC-SHA256 of both, under a key
// derived from SECRET_KEY. Nothing is stored: a token works until it expires
// and never after.
type PreviewTokens struct {
	key []byte
}

// NewPreviewTokens derives the signing key from secretKey.
func NewPreviewTokens(secretKey string) *PreviewTokens {
	m := hmac.New(sha256.New, []byte(secretKey))
	m.Write([]byte("chuno preview token v1"))
	return &PreviewTokens{key: m.Sum(nil)}
}

func (p *PreviewTokens) sign(body []byte) []byte {
	m := hmac.New(sha256.New, p.key)
	m.Write(body)
	return m.Sum(nil)
}

// Make returns a token that previews the gallery until expires.
func (p *PreviewTokens) Make(galleryID [16]byte, expires time.Time) string {
	body := make([]byte, 0, 24)
	body = append(body, galleryID[:]...)
	body = binary.BigEndian.AppendUint64(body, uint64(expires.Unix())) //nolint:gosec // G115: a Unix time, never negative here
	return previewPrefix + b64url.EncodeToString(body) + "." + b64url.EncodeToString(p.sign(body))
}

// IsPreview reports whether token is a preview token, valid or not.
func IsPreview(token string) bool { return strings.HasPrefix(token, previewPrefix) }

// Parse returns the gallery a token previews, if it is genuine and hasn't
// expired at now.
func (p *PreviewTokens) Parse(token string, now time.Time) ([16]byte, bool) {
	var id [16]byte
	rawBody, rawSig, ok := strings.Cut(strings.TrimPrefix(token, previewPrefix), ".")
	if !ok || !IsPreview(token) {
		return id, false
	}
	body, err := b64url.DecodeString(rawBody)
	if err != nil || len(body) != 24 {
		return id, false
	}
	sig, err := b64url.DecodeString(rawSig)
	if err != nil || !hmac.Equal(sig, p.sign(body)) {
		return id, false
	}
	if int64(binary.BigEndian.Uint64(body[16:])) <= now.Unix() { //nolint:gosec // G115: signed by us, a Unix time
		return id, false
	}
	copy(id[:], body[:16])
	return id, true
}
