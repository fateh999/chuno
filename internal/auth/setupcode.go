package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"strings"
	"sync"
)

// setupAlphabet has no 0/O or 1/I/L, so the code is easy to copy by hand.
const setupAlphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

// SetupCode is the one-time code that lets the first visitor create the
// owner. It lives in memory only and is printed to the logs at start-up.
type SetupCode struct {
	mu   sync.Mutex
	code string
}

// NewSetupCode makes a random code like ABCD-EFGH-JKMN (about 59 bits).
func NewSetupCode() *SetupCode {
	return &SetupCode{code: newCode()}
}

// newCode returns 12 random letters from setupAlphabet as ABCD-EFGH-JKMN.
func newCode() string {
	b := make([]byte, 12)
	for i := range b {
		b[i] = setupAlphabet[randIndex(len(setupAlphabet))]
	}
	s := string(b)
	return s[0:4] + "-" + s[4:8] + "-" + s[8:12]
}

func randIndex(n int) int {
	// Rejection sampling keeps every letter equally likely.
	limit := 256 - 256%n
	var b [1]byte
	for {
		_, _ = rand.Read(b[:])
		if int(b[0]) < limit {
			return int(b[0]) % n
		}
	}
}

// String returns the code for the logs.
func (s *SetupCode) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.code
}

// Check reports whether input is the code, in constant time. Case, spaces
// and dashes don't matter. A used or nil code matches nothing.
func (s *SetupCode) Check(input string) bool {
	if s == nil {
		return false
	}
	s.mu.Lock()
	code := s.code
	s.mu.Unlock()
	if code == "" {
		return false
	}
	// Hash both so the comparison doesn't depend on the input's length.
	a := sha256.Sum256([]byte(normalizeCode(input)))
	b := sha256.Sum256([]byte(normalizeCode(code)))
	return subtle.ConstantTimeCompare(a[:], b[:]) == 1
}

// Use retires the code once the owner exists.
func (s *SetupCode) Use() {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.code = ""
	s.mu.Unlock()
}

// Active reports whether the code can still be used.
func (s *SetupCode) Active() bool { return s != nil && s.String() != "" }

func normalizeCode(s string) string {
	return strings.Map(func(r rune) rune {
		if r == '-' || r == ' ' || r == '\t' {
			return -1
		}
		if r >= 'a' && r <= 'z' {
			return r - 'a' + 'A'
		}
		return r
	}, s)
}
