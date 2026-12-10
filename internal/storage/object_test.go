package storage

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"golang.org/x/sync/errgroup"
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

func TestDeleteFolderRealBucket(t *testing.T) {
	b := testBucketFromEnv(t)
	ctx := context.Background()
	client := &http.Client{}
	put := func(key string) error {
		link, err := b.PresignPut(ctx, key, "text/plain", time.Now())
		if err != nil {
			return err
		}
		req, _ := http.NewRequestWithContext(ctx, http.MethodPut, link, strings.NewReader("x"))
		req.Header.Set("Content-Type", "text/plain")
		resp, err := client.Do(req)
		if err != nil {
			return err
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return fmt.Errorf("PUT %s: %d", key, resp.StatusCode)
		}
		return nil
	}
	// More than one listing page (1000), plus neighbours that must stay:
	// another gallery, and one whose name starts the same.
	var g errgroup.Group
	g.SetLimit(16)
	for i := range 1005 {
		g.Go(func() error { return put(fmt.Sprintf("galleries/g1/p%d/400.webp", i)) })
	}
	if err := g.Wait(); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"galleries/g2/p/400.webp", "galleries/g1x/p/400.webp"} {
		if err := put(k); err != nil {
			t.Fatal(err)
		}
	}

	n, err := b.DeleteFolder(ctx, client, "galleries/g1")
	if err != nil || n != 1005 {
		t.Fatalf("DeleteFolder = %d, %v", n, err)
	}
	if keys, err := b.list(ctx, client, "galleries/g1"); err != nil || len(keys) != 0 {
		t.Fatalf("left behind: %d keys, %v", len(keys), err)
	}
	for _, k := range []string{"galleries/g2/p/400.webp", "galleries/g1x/p/400.webp"} {
		if _, err := b.ReadSmall(ctx, client, k, 10); err != nil {
			t.Errorf("%s: %v", k, err)
		}
	}
	// Again: nothing to do, no error.
	if n, err := b.DeleteFolder(ctx, client, "galleries/g1"); err != nil || n != 0 {
		t.Errorf("second run = %d, %v", n, err)
	}
	_, _ = b.DeleteFolder(ctx, client, "galleries")
}
