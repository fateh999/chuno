package storage

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"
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
