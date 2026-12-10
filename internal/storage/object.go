package storage

import (
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"golang.org/x/sync/errgroup"
)

// Errors from ReadSmall.
var (
	ErrNotFound = errors.New("storage: no such object")
	ErrTooLarge = errors.New("storage: object is too large")
)

// ReadSmall reads a small file the server must check, like an uploaded logo.
// Photos never come through here. It fails with ErrTooLarge past limit bytes.
func (b *Bucket) ReadSmall(ctx context.Context, client *http.Client, key string, limit int64) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, testTimeout)
	defer cancel()
	link, err := b.presign(ctx, http.MethodGet, key, "", time.Now(), PutValidity, nil)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link, nil)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, errors.New(scrub(err.Error()))
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode == http.StatusNotFound {
		return nil, ErrNotFound
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("storage: read %s: %d", key, resp.StatusCode)
	}
	if resp.ContentLength > limit {
		return nil, ErrTooLarge
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, ErrTooLarge
	}
	return data, nil
}

// Delete removes key. A key that is already gone is not an error.
func (b *Bucket) Delete(ctx context.Context, client *http.Client, key string) error {
	f, detail := b.do(ctx, client, http.MethodDelete, key, nil)
	if f != FailNone {
		return fmt.Errorf("storage: delete %s: %s %s", key, f, detail)
	}
	return nil
}

// maxListBody caps a listing page: 1000 keys with their details.
const maxListBody = 8 << 20

// listPage is the part of a ListObjectsV2 answer we read.
type listPage struct {
	Keys []string `xml:"Contents>Key"`
}

// list returns the first keys (up to 1000) under folder, relative to the
// prefix like every key here.
func (b *Bucket) list(ctx context.Context, client *http.Client, folder string) ([]string, error) {
	u, err := b.bucketURL()
	if err != nil {
		return nil, err
	}
	full := strings.Trim(folder, "/") + "/"
	if b.Prefix != "" {
		full = b.Prefix + "/" + full
	}
	extra := url.Values{"list-type": {"2"}, "prefix": {full}}
	ctx, cancel := context.WithTimeout(ctx, testTimeout)
	defer cancel()
	link, err := b.presignURL(ctx, http.MethodGet, u, "", time.Now(), PutValidity, extra)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link, nil)
	if err != nil {
		return nil, err
	}
	body, f, detail := sendLimit(client, req, maxListBody)
	if f != FailNone {
		return nil, fmt.Errorf("storage: list %s: %s %s", folder, f, detail)
	}
	var page listPage
	if err := xml.Unmarshal(body, &page); err != nil {
		return nil, fmt.Errorf("storage: list %s: %w", folder, err)
	}
	keys := make([]string, 0, len(page.Keys))
	for _, k := range page.Keys {
		keys = append(keys, strings.TrimPrefix(k, b.Prefix+"/"))
	}
	return keys, nil
}

// DeleteFolder removes every file under folder, a few at a time, and
// returns how many it removed. Running it again after a failure finishes
// the job: files already gone are not listed.
func (b *Bucket) DeleteFolder(ctx context.Context, client *http.Client, folder string) (int, error) {
	deleted := 0
	for {
		// Always the first page: what was deleted is no longer listed.
		keys, err := b.list(ctx, client, folder)
		if err != nil || len(keys) == 0 {
			return deleted, err
		}
		g, gctx := errgroup.WithContext(ctx)
		g.SetLimit(8)
		for _, k := range keys {
			g.Go(func() error { return b.Delete(gctx, client, k) })
		}
		if err := g.Wait(); err != nil {
			return deleted, err
		}
		deleted += len(keys)
	}
}
