package storage

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"
)

func TestScrub(t *testing.T) {
	in := `Put "http://x:9000/b/k?X-Amz-Signature=abc": dial tcp: connection refused`
	if got := scrub(in); strings.Contains(got, "Signature") || !strings.Contains(got, "connection refused") {
		t.Errorf("scrub = %q", got)
	}
}

// testBucketFromEnv is a real bucket from TEST_S3_*, or skips the test.
func testBucketFromEnv(t *testing.T) *Bucket {
	t.Helper()
	endpoint := os.Getenv("TEST_S3_ENDPOINT")
	if endpoint == "" {
		t.Skip("TEST_S3_ENDPOINT not set; skipping bucket test")
	}
	return &Bucket{
		Provider: ProviderOther, Endpoint: endpoint, Region: RegionFor(ProviderOther, endpoint),
		Name: os.Getenv("TEST_S3_BUCKET"), Prefix: "chuno-test/" + randomName(),
		AccessKeyID: os.Getenv("TEST_S3_ACCESS_KEY_ID"), SecretAccessKey: os.Getenv("TEST_S3_SECRET_ACCESS_KEY"),
	}
}

func TestCheckRealBucket(t *testing.T) {
	b := testBucketFromEnv(t)
	ctx := context.Background()
	client := &http.Client{}

	if res := Check(ctx, client, b); !res.OK() || !res.Write || !res.Read || !res.Delete {
		t.Fatalf("Check = %+v", res)
	}

	wrong := *b
	wrong.SecretAccessKey = "wrong"
	if res := Check(ctx, client, &wrong); res.Failure != FailDenied || res.Write || res.Read || res.Delete {
		t.Errorf("wrong secret: %+v", res)
	}
	missing := *b
	missing.Name = "no-such-bucket-" + randomName()
	if res := Check(ctx, client, &missing); res.Failure != FailNoBucket || res.Write {
		t.Errorf("missing bucket: %+v", res)
	}
	dead := *b
	dead.Endpoint = "http://127.0.0.1:1"
	if res := Check(ctx, client, &dead); res.Failure != FailUnreachable || res.Write || res.Read || res.Delete {
		t.Errorf("dead endpoint: %+v", res)
	}
}

// TestBrowserRoundTrip uploads with a PUT link and loads with a GET link, as
// the photographer's browser and the family's phones will.
func TestBrowserRoundTrip(t *testing.T) {
	b := testBucketFromEnv(t)
	ctx := context.Background()
	now := time.Now()
	key := "g/photo 1.jpg"
	put, err := b.PresignPut(ctx, key, "image/jpeg", now)
	if err != nil {
		t.Fatal(err)
	}
	body := []byte("not really a jpeg")
	req, _ := http.NewRequest(http.MethodPut, put, bytes.NewReader(body))
	req.Header.Set("Content-Type", "image/jpeg")
	resp, err := http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("PUT: %v %v", err, resp)
	}
	_ = resp.Body.Close()

	// Another content type than the one signed is refused.
	req, _ = http.NewRequest(http.MethodPut, put, bytes.NewReader(body))
	req.Header.Set("Content-Type", "text/html")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Errorf("PUT with another content type: %d", resp.StatusCode)
	}

	get, _ := b.PresignGet(ctx, key, now)
	resp, err = http.Get(get) //nolint:gosec,noctx // test URL
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !bytes.Equal(got, body) {
		t.Errorf("GET = %d %q", resp.StatusCode, got)
	}
	if u, _ := url.Parse(get); !strings.Contains(u.Path, b.Prefix+"/g/") {
		t.Errorf("object is outside STORAGE_PREFIX: %s", u.Path)
	}
	del, _ := b.presignDelete(ctx, key, now)
	req, _ = http.NewRequest(http.MethodDelete, del, nil)
	if resp, err := http.DefaultClient.Do(req); err == nil {
		_ = resp.Body.Close()
	}
}
