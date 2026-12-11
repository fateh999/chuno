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

// Open streams a file the server reads itself, like a backup to restore.
// Photos never come through here. It fails with ErrNotFound when key isn't
// there and ErrTooLarge when the bucket says it is over limit bytes. ctx
// bounds the whole read; close the body when done.
func (b *Bucket) Open(ctx context.Context, client *http.Client, key string, limit int64) (io.ReadCloser, error) {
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
	switch {
	case resp.StatusCode == http.StatusNotFound:
		err = ErrNotFound
	case resp.StatusCode != http.StatusOK:
		err = fmt.Errorf("storage: read %s: %d", key, resp.StatusCode)
	case resp.ContentLength > limit:
		err = ErrTooLarge
	}
	if err != nil {
		_ = resp.Body.Close()
		return nil, err
	}
	return resp.Body, nil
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

// Object is one listed file.
type Object struct {
	// Key is relative to the prefix, like every key here.
	Key  string
	Size int64
}

// listPage is the part of a ListObjectsV2 answer we read.
type listPage struct {
	Contents []struct {
		Key  string `xml:"Key"`
		Size int64  `xml:"Size"`
	} `xml:"Contents"`
}

// List returns the first files (up to 1000, by key) under folder.
func (b *Bucket) List(ctx context.Context, client *http.Client, folder string) ([]Object, error) {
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
	objects := make([]Object, 0, len(page.Contents))
	for _, c := range page.Contents {
		objects = append(objects, Object{Key: strings.TrimPrefix(c.Key, b.Prefix+"/"), Size: c.Size})
	}
	return objects, nil
}

// Upload sends size bytes from body to key with a signed PUT, as one
// request. It is for files the server makes itself, like backups; photos
// never come through here.
func (b *Bucket) Upload(ctx context.Context, client *http.Client, key, contentType string, body io.Reader, size int64) error {
	link, err := b.PresignPut(ctx, key, contentType, time.Now())
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, link, body)
	if err != nil {
		return err
	}
	req.ContentLength = size
	req.Header.Set("Content-Type", contentType)
	_, f, detail := send(client, req)
	if f == failMissing {
		f = FailNoBucket
	}
	if f != FailNone {
		return &UploadError{Failure: f, Detail: detail}
	}
	return nil
}

// UploadError is a failed Upload: why, in the words of the connection test.
type UploadError struct {
	Failure Failure
	Detail  string
}

func (e *UploadError) Error() string {
	return strings.TrimSpace(fmt.Sprintf("storage: upload: %s %s", e.Failure, e.Detail))
}

// DeleteFolder removes every file under folder, a few at a time, and
// returns how many it removed. Running it again after a failure finishes
// the job: files already gone are not listed.
func (b *Bucket) DeleteFolder(ctx context.Context, client *http.Client, folder string) (int, error) {
	deleted := 0
	for {
		// Always the first page: what was deleted is no longer listed.
		keys, err := b.List(ctx, client, folder)
		if err != nil || len(keys) == 0 {
			return deleted, err
		}
		g, gctx := errgroup.WithContext(ctx)
		g.SetLimit(8)
		for _, k := range keys {
			g.Go(func() error { return b.Delete(gctx, client, k.Key) })
		}
		if err := g.Wait(); err != nil {
			return deleted, err
		}
		deleted += len(keys)
	}
}
