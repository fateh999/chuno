package auth

import (
	"strings"
	"testing"
	"time"
)

func TestPreviewTokens(t *testing.T) {
	p := NewPreviewTokens("a secret key that is long enough")
	id := [16]byte{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16}
	now := time.Unix(1_800_000_000, 0)
	tok := p.Make(id, now.Add(PreviewLifetime))
	if !IsPreview(tok) || strings.ContainsAny(tok, "/?#=+") {
		t.Fatalf("token %q", tok)
	}
	if got, ok := p.Parse(tok, now); !ok || got != id {
		t.Errorf("Parse = %v %v", got, ok)
	}
	if _, ok := p.Parse(tok, now.Add(PreviewLifetime)); ok {
		t.Error("an expired token still works")
	}
	if _, ok := NewPreviewTokens("another secret key, also long").Parse(tok, now); ok {
		t.Error("a token from another key works")
	}
	// Changing the gallery or the expiry breaks the signature.
	other := p.Make([16]byte{9}, now.Add(time.Hour))
	forged := other[:strings.LastIndex(other, ".")] + tok[strings.LastIndex(tok, "."):]
	for _, bad := range []string{forged, "preview.", "preview.x.y", "abcdefghijklmnopqrstuv", tok + "x"} {
		if _, ok := p.Parse(bad, now); ok {
			t.Errorf("Parse(%q) worked", bad)
		}
	}
	if IsPreview("abcdefghijklmnopqrstuv") {
		t.Error("a link token is a preview")
	}
}
