package auth

import (
	"bytes"
	"strings"
	"testing"
	"time"
)

func TestInviteToken(t *testing.T) {
	token, hash := NewInviteToken()
	if len(token) != 43 || strings.ContainsAny(token, "+/=") {
		t.Errorf("token = %q", token)
	}
	if len(hash) != 32 {
		t.Errorf("hash is %d bytes", len(hash))
	}
	if bytes.Contains(hash, []byte(token)) {
		t.Error("hash contains the token")
	}
	got, ok := HashInviteToken(token)
	if !ok || !bytes.Equal(got, hash) {
		t.Error("HashInviteToken(token) doesn't match the stored hash")
	}
	other, otherHash := NewInviteToken()
	if other == token || bytes.Equal(otherHash, hash) {
		t.Error("two tokens match")
	}
	for _, bad := range []string{"", "abc", token[:42], token + "A", strings.Repeat("!", 43), token[:42] + "."} {
		if _, ok := HashInviteToken(bad); ok {
			t.Errorf("HashInviteToken(%q) accepted", bad)
		}
	}
}

func TestInviteExpiry(t *testing.T) {
	now := time.Date(2026, 12, 10, 19, 42, 0, 0, time.UTC)
	if got := InviteExpiry(now); !got.Equal(time.Date(2026, 12, 12, 19, 42, 0, 0, time.UTC)) {
		t.Errorf("InviteExpiry = %v, want 48 hours later", got)
	}
}
