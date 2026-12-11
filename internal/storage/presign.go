package storage

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	v4 "github.com/aws/aws-sdk-go-v2/aws/signer/v4"
)

// Signing windows for GET links. Phones cache photos by URL, so a photo's
// link must not change on every page load. Every GET link is signed as if at
// the start of the current window, so all links made in one window are
// byte-for-byte the same. Each stays valid for GetValidity from the window's
// start: at least GetValidity-GetWindow (4 hours) after it was handed out.
const (
	GetWindow   = 4 * time.Hour
	GetValidity = 8 * time.Hour
)

// PutValidity is how long an upload link works. Uploads start right away.
const PutValidity = 15 * time.Minute

// unsignedPayload lets the browser send the body without us hashing it.
const unsignedPayload = "UNSIGNED-PAYLOAD"

// WindowStart is the start of the signing window that holds t.
func WindowStart(t time.Time) time.Time { return t.UTC().Truncate(GetWindow) }

// PresignGet returns a link that downloads key. Links made in the same
// signing window are identical, so phones can cache the photo.
func (b *Bucket) PresignGet(ctx context.Context, key string, now time.Time) (string, error) {
	return b.presign(ctx, http.MethodGet, key, "", WindowStart(now), GetValidity, nil)
}

// PresignGetFile is PresignGet for a file that must never open as a page,
// like an SVG logo: the bucket answers with contentType, as a download. An
// <img> still shows it; opening the link in a tab saves the file instead of
// rendering it on the bucket's address.
func (b *Bucket) PresignGetFile(ctx context.Context, key, contentType string, now time.Time) (string, error) {
	override := url.Values{
		"response-content-type":        {contentType},
		"response-content-disposition": {"attachment"},
	}
	return b.presign(ctx, http.MethodGet, key, "", WindowStart(now), GetValidity, override)
}

// PresignDownload returns a link that saves key as filename, valid for valid
// from now. Unlike PresignGet it is not shared or cached: it is made for
// one click.
func (b *Bucket) PresignDownload(ctx context.Context, key, filename, contentType string, now time.Time, valid time.Duration) (string, error) {
	override := url.Values{
		"response-content-type":        {contentType},
		"response-content-disposition": {attachment(filename)},
	}
	return b.presign(ctx, http.MethodGet, key, "", now, valid, override)
}

// attachment is a Content-Disposition that saves the file as filename. A
// name beyond ASCII, like a Hindi one, also goes in filename* (RFC 6266),
// with an ASCII stand-in for old browsers.
func attachment(filename string) string {
	plain := strings.Map(func(c rune) rune {
		if c < ' ' || c > '~' || c == '"' || c == '\\' {
			return '_'
		}
		return c
	}, filename)
	if plain == filename {
		return `attachment; filename="` + plain + `"`
	}
	var enc strings.Builder
	for _, c := range []byte(filename) {
		if 'a' <= c && c <= 'z' || 'A' <= c && c <= 'Z' || '0' <= c && c <= '9' || strings.IndexByte("!#$&+-.^_`|~", c) >= 0 {
			enc.WriteByte(c)
		} else {
			fmt.Fprintf(&enc, "%%%02X", c)
		}
	}
	return `attachment; filename="` + plain + `"; filename*=UTF-8''` + enc.String()
}

// PresignPut returns a link the browser uploads key to. The browser must send
// exactly this Content-Type.
func (b *Bucket) PresignPut(ctx context.Context, key, contentType string, now time.Time) (string, error) {
	return b.presign(ctx, http.MethodPut, key, contentType, now, PutValidity, nil)
}

func (b *Bucket) presign(ctx context.Context, method, key, contentType string, at time.Time, valid time.Duration, extra url.Values) (string, error) {
	u, err := b.objectURL(key)
	if err != nil {
		return "", err
	}
	return b.presignURL(ctx, method, u, contentType, at, valid, extra)
}

// presignURL signs a request to u, an object or the bucket itself.
func (b *Bucket) presignURL(ctx context.Context, method string, u *url.URL, contentType string, at time.Time, valid time.Duration, extra url.Values) (string, error) {
	q := u.Query()
	q.Set("X-Amz-Expires", strconv.Itoa(int(valid/time.Second)))
	for k, v := range extra {
		q[k] = v
	}
	u.RawQuery = q.Encode()
	req, err := http.NewRequestWithContext(ctx, method, u.String(), nil)
	if err != nil {
		return "", err
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	// A new signer each time: a shared one caches signing keys by access key
	// ID, so a corrected secret for the same ID would keep failing until
	// midnight. S3 needs paths signed as sent, not escaped twice.
	signer := v4.NewSigner(func(o *v4.SignerOptions) { o.DisableURIPathEscaping = true })
	creds := aws.Credentials{AccessKeyID: b.AccessKeyID, SecretAccessKey: b.SecretAccessKey}
	signed, _, err := signer.PresignHTTP(ctx, creds, req, unsignedPayload, "s3", b.Region, at)
	return signed, err
}
