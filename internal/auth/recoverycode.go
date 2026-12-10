package auth

import (
	"crypto/sha256"
	"crypto/subtle"
	"time"
)

// RecoveryCodeLifetime is how long an owner recovery code works.
const RecoveryCodeLifetime = 15 * time.Minute

// NewRecoveryCode makes an owner recovery code in the setup code's format
// (about 59 bits). The code goes to the logs; only its hash is stored.
func NewRecoveryCode() (code string, hash []byte) {
	code = newCode()
	return code, HashRecoveryCode(code)
}

// HashRecoveryCode is the SHA-256 of the code with case, spaces and dashes
// removed. The code is random, so a plain hash is enough.
func HashRecoveryCode(code string) []byte {
	h := sha256.Sum256([]byte(normalizeCode(code)))
	return h[:]
}

// StoredRecoveryCode is a recovery code as the database keeps it.
type StoredRecoveryCode struct {
	Hash      []byte
	ExpiresAt time.Time
	Used      bool
}

// Matches reports whether input is this code and it can still be used at
// now. The hash comparison is constant-time.
func (c StoredRecoveryCode) Matches(input string, now time.Time) bool {
	ok := subtle.ConstantTimeCompare(HashRecoveryCode(input), c.Hash) == 1
	return ok && !c.Used && now.Before(c.ExpiresAt)
}
