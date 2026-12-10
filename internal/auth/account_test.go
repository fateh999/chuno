package auth

import (
	"regexp"
	"testing"
	"time"
)

func TestDeviceLabel(t *testing.T) {
	tests := []struct{ ua, want string }{
		{"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", "Chrome on Mac"},
		{"Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1", "Safari on iPhone"},
		{"Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.6099.119 Mobile/15E148 Safari/604.1", "Chrome on iPad"},
		{"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", "Safari on Mac"},
		{"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0", "Edge on Windows"},
		{"Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0", "Firefox on Windows"},
		{"Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0", "Firefox on Linux"},
		{"Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36", "Samsung Internet on Android"},
		{"Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36", "Chrome on Android"},
		{"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/115.0.0.0", "Opera on Windows"},
		{"Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", "Chrome on ChromeOS"},
		{"Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 300.0", "Safari on iPhone"},
		{"curl/8.7.1", "Unknown browser"},
		{"", "Unknown browser"},
	}
	for _, tt := range tests {
		if got := DeviceLabel(tt.ua); got != tt.want {
			t.Errorf("DeviceLabel(%q) = %q, want %q", tt.ua, got, tt.want)
		}
	}
}

func TestRecoveryCode(t *testing.T) {
	code, hash := NewRecoveryCode()
	if !regexp.MustCompile(`^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$`).MatchString(code) {
		t.Fatalf("code %q has the wrong format", code)
	}
	if other, _ := NewRecoveryCode(); other == code {
		t.Fatal("two codes are the same")
	}
	now := time.Now()
	c := StoredRecoveryCode{Hash: hash, ExpiresAt: now.Add(RecoveryCodeLifetime)}

	if !c.Matches(code, now) {
		t.Error("fresh code doesn't match")
	}
	// Case, spaces and dashes don't matter, as for the setup code.
	lower := []byte(code)
	for i, b := range lower {
		if b >= 'A' && b <= 'Z' {
			lower[i] = b + 'a' - 'A'
		}
	}
	if !c.Matches(" "+string(lower)+" ", now) {
		t.Error("lower-case code with spaces doesn't match")
	}
	if c.Matches("AAAA-AAAA-AAAA", now) || c.Matches("", now) {
		t.Error("wrong code matches")
	}

	// Expires after 15 minutes.
	if !c.Matches(code, now.Add(RecoveryCodeLifetime-time.Second)) {
		t.Error("code expired early")
	}
	if c.Matches(code, now.Add(RecoveryCodeLifetime)) || c.Matches(code, now.Add(time.Hour)) {
		t.Error("expired code still matches")
	}

	// Works once.
	c.Used = true
	if c.Matches(code, now) {
		t.Error("used code still matches")
	}
}
