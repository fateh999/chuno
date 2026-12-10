package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"time"
)

// InviteLifetime is how long an invite link works.
const InviteLifetime = 48 * time.Hour

// Invite link attempts allowed per IP in each window. Every look-up of a
// token counts, used or not.
const (
	InviteAttempts = 20
	InviteWindow   = 15 * time.Minute
)

const inviteTokenBytes = 32

// NewInviteToken returns a random link token (256 bits, base64url, 43
// characters) and the hash to store. The token itself is never stored.
func NewInviteToken() (token string, hash []byte) {
	b := make([]byte, inviteTokenBytes)
	_, _ = rand.Read(b) // crypto/rand.Read never fails
	token = b64url.EncodeToString(b)
	return token, hashToken(b)
}

// HashInviteToken returns the stored hash for a token from a link, or false
// if the token isn't one we could have made. A plain SHA-256 is enough: the
// token is 256 random bits, so there is nothing to guess.
func HashInviteToken(token string) ([]byte, bool) {
	b, err := b64url.DecodeString(token)
	if err != nil || len(b) != inviteTokenBytes {
		return nil, false
	}
	return hashToken(b), true
}

func hashToken(b []byte) []byte {
	h := sha256.Sum256(b)
	return h[:]
}

// InviteExpiry is when an invite made at now stops working.
func InviteExpiry(now time.Time) time.Time { return now.Add(InviteLifetime) }
