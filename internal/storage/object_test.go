package storage

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/url"
	"testing"
	"time"
)

func TestPresignGetFile(t *testing.T) {
	b := testBucket()
	ctx := context.Background()
	start := time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC)
	first, err := b.PresignGetFile(ctx, "branding/logo.svg", "image/svg+xml", start)
	if err != nil {
		t.Fatal(err)
	}
	if later, _ := b.PresignGetFile(ctx, "branding/logo.svg", "image/svg+xml", start.Add(time.Hour)); later != first {
		t.Error("file link changes within one window")
	}
	q, _ := url.Parse(first)
	if q.Query().Get("response-content-type") != "image/svg+xml" || q.Query().Get("response-content-disposition") != "attachment" {
		t.Errorf("link must force the type and a download: %s", first)
	}
	if plain, _ := b.PresignGet(ctx, "branding/logo.svg", start); plain == first {
		t.Error("overrides not signed")
	}
}

// A small file round trip on a real bucket: upload with a signed PUT, read it
// back with ReadSmall, then delete it.
func TestReadSmallAndDeleteRealBucket(t *testing.T) {
	b := testBucketFromEnv(t)
	ctx := context.Background()
	client := &http.Client{}
	body := []byte("<svg xmlns='http://www.w3.org/2000/svg'/>")
	put, err := b.PresignPut(ctx, "branding/x.svg", "image/svg+xml", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequestWithContext(ctx, http.MethodPut, put, bytes.NewReader(body))
	req.Header.Set("Content-Type", "image/svg+xml")
	resp, err := client.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("PUT = %v %v", resp, err)
	}
	_ = resp.Body.Close()

	if got, err := b.ReadSmall(ctx, client, "branding/x.svg", 1<<10); err != nil || !bytes.Equal(got, body) {
		t.Errorf("ReadSmall = %q, %v", got, err)
	}
	if _, err := b.ReadSmall(ctx, client, "branding/x.svg", 10); !errors.Is(err, ErrTooLarge) {
		t.Errorf("over the limit: %v", err)
	}

	// The file link answers as a download with the forced type.
	link, _ := b.PresignGetFile(ctx, "branding/x.svg", "image/svg+xml", time.Now())
	resp, err = client.Get(link)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || resp.Header.Get("Content-Disposition") != "attachment" || resp.Header.Get("Content-Type") != "image/svg+xml" {
		t.Errorf("file link: %d %v", resp.StatusCode, resp.Header)
	}

	if err := b.Delete(ctx, client, "branding/x.svg"); err != nil {
		t.Fatal(err)
	}
	if _, err := b.ReadSmall(ctx, client, "branding/x.svg", 1<<10); !errors.Is(err, ErrNotFound) {
		t.Errorf("after delete: %v", err)
	}
}
