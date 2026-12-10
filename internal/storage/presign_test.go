package storage

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

func testBucket() *Bucket {
	return &Bucket{
		Provider: ProviderR2, Endpoint: "https://acct.r2.cloudflarestorage.com", Region: "auto",
		Name: "photos", Prefix: "studio/a", AccessKeyID: "AKID", SecretAccessKey: "secret",
	}
}

func TestGetLinksStableWithinWindow(t *testing.T) {
	b := testBucket()
	ctx := context.Background()
	start := time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC) // a window boundary
	first, err := b.PresignGet(ctx, "g/1/1600.jpg", start)
	if err != nil {
		t.Fatal(err)
	}
	for _, d := range []time.Duration{time.Second, time.Hour, GetWindow - time.Second} {
		got, err := b.PresignGet(ctx, "g/1/1600.jpg", start.Add(d))
		if err != nil {
			t.Fatal(err)
		}
		if got != first {
			t.Errorf("link at +%v differs within one window:\n%s\n%s", d, got, first)
		}
	}
	// Another time zone is the same instant, so the same link.
	if got, _ := b.PresignGet(ctx, "g/1/1600.jpg", start.Add(time.Hour).In(time.FixedZone("IST", 19800))); got != first {
		t.Error("link depends on the time zone")
	}
	next, _ := b.PresignGet(ctx, "g/1/1600.jpg", start.Add(GetWindow))
	if next == first {
		t.Error("link is the same in the next window")
	}
	other, _ := b.PresignGet(ctx, "g/1/400.jpg", start)
	if other == first {
		t.Error("two keys share a link")
	}

	u, _ := url.Parse(first)
	q := u.Query()
	if q.Get("X-Amz-Date") != "20261210T080000Z" || q.Get("X-Amz-Expires") != "28800" {
		t.Errorf("date/expiry = %s / %s", q.Get("X-Amz-Date"), q.Get("X-Amz-Expires"))
	}
	if GetValidity-GetWindow < 4*time.Hour || GetValidity > 7*24*time.Hour {
		t.Error("a link must work for hours after it is handed out, and S3 allows at most 7 days")
	}
}

func TestLinksUseTheS3Address(t *testing.T) {
	ctx := context.Background()
	now := time.Now()
	tests := []struct {
		b    *Bucket
		want string
	}{
		{testBucket(), "https://acct.r2.cloudflarestorage.com/photos/studio/a/g/a%20b.jpg"},
		{&Bucket{Provider: ProviderS3, Endpoint: "https://s3.eu-west-1.amazonaws.com", Region: "eu-west-1", Name: "photos"},
			"https://photos.s3.eu-west-1.amazonaws.com/g/a%20b.jpg"},
		{&Bucket{Provider: ProviderS3, Endpoint: "https://s3.eu-west-1.amazonaws.com", Region: "eu-west-1", Name: "my.photos"},
			"https://s3.eu-west-1.amazonaws.com/my.photos/g/a%20b.jpg"},
		{&Bucket{Provider: ProviderOther, Endpoint: "http://localhost:9000", Region: "us-east-1", Name: "dev"},
			"http://localhost:9000/dev/g/a%20b.jpg"},
	}
	for _, tt := range tests {
		for _, mk := range []func() (string, error){
			func() (string, error) { return tt.b.PresignGet(ctx, "g/a b.jpg", now) },
			func() (string, error) { return tt.b.PresignPut(ctx, "g/a b.jpg", "image/jpeg", now) },
		} {
			link, err := mk()
			if err != nil {
				t.Fatal(err)
			}
			if !strings.HasPrefix(link, tt.want+"?") {
				t.Errorf("link = %s, want %s?…", link, tt.want)
			}
			if !strings.Contains(link, "X-Amz-Signature=") {
				t.Errorf("link is not signed: %s", link)
			}
		}
	}
	put, _ := testBucket().PresignPut(ctx, "x.jpg", "image/jpeg", now)
	if u, _ := url.Parse(put); u.Query().Get("X-Amz-SignedHeaders") != "content-type;host" || u.Query().Get("X-Amz-Expires") != "900" {
		t.Errorf("upload link must sign the content type and expire soon: %s", put)
	}
	for _, key := range []string{"", "/", "a/../b", "a//b", "./a"} {
		if _, err := testBucket().PresignGet(ctx, key, now); err == nil {
			t.Errorf("key %q: want error", key)
		}
	}
}

// TestPresignKnownAnswer checks the signature against the example in the S3
// docs ("Authenticating Requests: Using Query Parameters").
func TestPresignKnownAnswer(t *testing.T) {
	b := &Bucket{
		Provider: ProviderS3, Endpoint: "https://s3.amazonaws.com", Region: "us-east-1", Name: "examplebucket",
		AccessKeyID: "AKIAIOSFODNN7EXAMPLE", SecretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
	}
	link, err := b.presign(context.Background(), http.MethodGet, "test.txt", "", time.Date(2013, 5, 24, 0, 0, 0, 0, time.UTC), 24*time.Hour, nil)
	if err != nil {
		t.Fatal(err)
	}
	const want = "aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404"
	if u, _ := url.Parse(link); u.Query().Get("X-Amz-Signature") != want || u.Host != "examplebucket.s3.amazonaws.com" {
		t.Errorf("link = %s", link)
	}
}

// A corrected secret for the same access key ID must sign differently at
// once (the SDK's signer caches keys by ID, so we never share one).
func TestNewSecretSameKeyID(t *testing.T) {
	now := time.Now()
	a := testBucket()
	first, _ := a.PresignGet(context.Background(), "k", now)
	a.SecretAccessKey = "corrected"
	if second, _ := a.PresignGet(context.Background(), "k", now); second == first {
		t.Error("new secret signed with the old one")
	}
}

func TestEndpointAndBucketChecks(t *testing.T) {
	good := map[string]string{
		"https://acct.r2.cloudflarestorage.com": "https://acct.r2.cloudflarestorage.com",
		" https://S3.example.com/ ":             "https://s3.example.com",
		"http://localhost:9000":                 "http://localhost:9000",
	}
	for in, want := range good {
		if got, err := CheckEndpoint(in); err != nil || got != want {
			t.Errorf("CheckEndpoint(%q) = %q, %v", in, got, err)
		}
	}
	for _, in := range []string{"", "s3.example.com", "ftp://x", "https://x.com/bucket", "https://u:p@x.com", "https://x.com?a=1"} {
		if _, err := CheckEndpoint(in); err == nil {
			t.Errorf("CheckEndpoint(%q): want error", in)
		}
	}
	for _, n := range []string{"abc", "my-photos.2026", "a1b"} {
		if CheckBucketName(n) != nil {
			t.Errorf("bucket %q refused", n)
		}
	}
	for _, n := range []string{"ab", "Photos", "-abc", "abc-", "a..b", "a_b", strings.Repeat("a", 64)} {
		if CheckBucketName(n) == nil {
			t.Errorf("bucket %q accepted", n)
		}
	}
}

func TestRegionAndProvider(t *testing.T) {
	tests := []struct {
		p        Provider
		endpoint string
		want     string
	}{
		{ProviderR2, "https://acct.r2.cloudflarestorage.com", "auto"},
		{ProviderS3, "https://s3.amazonaws.com", "us-east-1"},
		{ProviderS3, "https://s3.ap-south-1.amazonaws.com", "ap-south-1"},
		{ProviderS3, "https://s3-us-west-2.amazonaws.com", "us-west-2"},
		{ProviderOther, "https://s3.us-west-004.backblazeb2.com", "us-west-004"},
		{ProviderOther, "https://nyc3.digitaloceanspaces.com", "us-east-1"},
		{ProviderOther, "http://localhost:9000", "us-east-1"},
	}
	for _, tt := range tests {
		if got := RegionFor(tt.p, tt.endpoint); got != tt.want {
			t.Errorf("RegionFor(%s, %s) = %s, want %s", tt.p, tt.endpoint, got, tt.want)
		}
	}
	guesses := map[string]Provider{
		"https://acct.r2.cloudflarestorage.com": ProviderR2,
		"https://s3.eu-west-1.amazonaws.com":    ProviderS3,
		"http://localhost:9000":                 ProviderOther,
	}
	for e, want := range guesses {
		if got := GuessProvider(e); got != want {
			t.Errorf("GuessProvider(%s) = %s", e, got)
		}
	}
}

func TestSealer(t *testing.T) {
	s, err := NewSealer("0123456789abcdef0123456789abcdef")
	if err != nil {
		t.Fatal(err)
	}
	sealed := s.Seal("top secret", "AKID")
	if bytes.Contains(sealed, []byte("top secret")) {
		t.Error("secret stored in the clear")
	}
	if again := s.Seal("top secret", "AKID"); bytes.Equal(again, sealed) {
		t.Error("two seals are equal: nonce reused")
	}
	if got, err := s.Open(sealed, "AKID"); err != nil || got != "top secret" {
		t.Errorf("Open = %q, %v", got, err)
	}
	if _, err := s.Open(sealed, "OTHER"); !errors.Is(err, ErrUnreadable) {
		t.Error("opened with another access key ID")
	}
	other, _ := NewSealer("another-secret-key-another-secret-key")
	if _, err := other.Open(sealed, "AKID"); !errors.Is(err, ErrUnreadable) {
		t.Error("opened with another SECRET_KEY")
	}
	tampered := bytes.Clone(sealed)
	tampered[len(tampered)-1] ^= 1
	for _, bad := range [][]byte{tampered, nil, {9}, sealed[:5]} {
		if _, err := s.Open(bad, "AKID"); !errors.Is(err, ErrUnreadable) {
			t.Errorf("Open(%x): want ErrUnreadable", bad)
		}
	}
}
