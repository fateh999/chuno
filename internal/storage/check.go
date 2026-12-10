package storage

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// Failure says why a connection test failed. The Storage card words it.
type Failure string

// Failures, most specific first.
const (
	FailNone        Failure = ""
	FailDenied      Failure = "access_denied"   // keys wrong, deleted or without permission
	FailNoBucket    Failure = "no_bucket"       // the bucket doesn't exist
	FailUnreachable Failure = "unreachable"     // no answer from the endpoint
	FailPublic      Failure = "public"          // anyone can read the bucket
	FailKeys        Failure = "keys_unreadable" // stored keys can't be decrypted (SECRET_KEY changed)
	FailOther       Failure = "error"
)

// Result is one connection test: each step, and the first failure.
type Result struct {
	Write  bool
	Read   bool
	Delete bool
	// Failure is FailNone when every step passed and the bucket is private.
	Failure Failure
	// Detail is the provider's error code or the network error, for the logs.
	Detail string
}

// OK reports whether the bucket works and is private.
func (r Result) OK() bool { return r.Failure == FailNone }

// testTimeout limits each step, so a dead endpoint can't hang the page.
const testTimeout = 10 * time.Second

// Check writes, reads and deletes a small object under the prefix, and checks
// that the object can't be read without a signature. Each step runs even if an
// earlier one failed, so the card can show which permission is missing. It
// uses signed links, the same way browsers and phones will.
func Check(ctx context.Context, client *http.Client, b *Bucket) Result {
	var res Result
	fail := func(f Failure, detail string) {
		if res.Failure == FailNone {
			res.Failure, res.Detail = f, detail
		}
	}
	key := ".chuno-test/" + randomName()
	body := []byte("chuno connection test " + time.Now().UTC().Format(time.RFC3339))

	f, detail := b.do(ctx, client, http.MethodPut, key, body)
	res.Write = f == FailNone
	fail(f, detail)

	got, f, detail := b.get(ctx, client, key)
	if res.Write {
		res.Read = f == FailNone && bytes.Equal(got, body)
		if f == FailNone && !res.Read {
			f, detail = FailOther, "read back different bytes"
		}
		if f == failMissing {
			f = FailOther
		}
	} else {
		// Nothing was written: a missing object still shows read access.
		res.Read = f == FailNone || f == failMissing
		if f == failMissing {
			f = FailNone
		}
	}
	fail(f, detail)

	if res.Write && b.publiclyReadable(ctx, client, key) {
		fail(FailPublic, "object readable without a signature")
	}

	f, detail = b.do(ctx, client, http.MethodDelete, key, nil)
	res.Delete = f == FailNone
	fail(f, detail)
	return res
}

// presignDelete is used only by the connection test.
func (b *Bucket) presignDelete(ctx context.Context, key string, now time.Time) (string, error) {
	return b.presign(ctx, http.MethodDelete, key, "", now, PutValidity, nil)
}

// failMissing is a GET of an object that isn't there. Only used inside Check.
const failMissing Failure = "missing"

func randomName() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// do sends a signed PUT or DELETE.
func (b *Bucket) do(ctx context.Context, client *http.Client, method, key string, body []byte) (Failure, string) {
	ctx, cancel := context.WithTimeout(ctx, testTimeout)
	defer cancel()
	var link string
	var err error
	switch method {
	case http.MethodPut:
		link, err = b.PresignPut(ctx, key, "text/plain", time.Now())
	default:
		link, err = b.presignDelete(ctx, key, time.Now())
	}
	if err != nil {
		return FailOther, err.Error()
	}
	req, err := http.NewRequestWithContext(ctx, method, link, bytes.NewReader(body))
	if err != nil {
		return FailOther, err.Error()
	}
	if method == http.MethodPut {
		req.Header.Set("Content-Type", "text/plain")
	}
	_, f, detail := send(client, req)
	if f == failMissing {
		// A 404 on a write or delete means the bucket isn't there.
		f = FailNoBucket
	}
	return f, detail
}

// get reads key with a signed GET link made now.
func (b *Bucket) get(ctx context.Context, client *http.Client, key string) ([]byte, Failure, string) {
	ctx, cancel := context.WithTimeout(ctx, testTimeout)
	defer cancel()
	link, err := b.presign(ctx, http.MethodGet, key, "", time.Now(), PutValidity, nil)
	if err != nil {
		return nil, FailOther, err.Error()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link, nil)
	if err != nil {
		return nil, FailOther, err.Error()
	}
	return send(client, req)
}

// publiclyReadable tries key with no signature at all.
func (b *Bucket) publiclyReadable(ctx context.Context, client *http.Client, key string) bool {
	ctx, cancel := context.WithTimeout(ctx, testTimeout)
	defer cancel()
	u, err := b.objectURL(key)
	if err != nil {
		return false
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return false
	}
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	defer func() { _ = resp.Body.Close() }()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
	return resp.StatusCode == http.StatusOK
}

// maxBody caps what we read from the provider.
const maxBody = 1 << 16

func send(client *http.Client, req *http.Request) ([]byte, Failure, string) {
	return sendLimit(client, req, maxBody)
}

// sendLimit is send with its own cap on the body, for answers that can be
// long, like a page of 1000 listed keys.
func sendLimit(client *http.Client, req *http.Request, limit int64) ([]byte, Failure, string) {
	resp, err := client.Do(req)
	if err != nil {
		var ue interface{ Timeout() bool }
		if errors.As(err, &ue) && ue.Timeout() {
			return nil, FailUnreachable, "timed out"
		}
		return nil, FailUnreachable, scrub(err.Error())
	}
	defer func() { _ = resp.Body.Close() }()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, limit))
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return body, FailNone, ""
	}
	code := s3ErrorCode(body)
	return nil, classify(resp.StatusCode, code), strings.TrimSpace(fmt.Sprintf("%d %s", resp.StatusCode, code))
}

// scrub drops the signed query from a net/http error, so logs never hold a
// working link.
func scrub(msg string) string {
	if i := strings.Index(msg, "?"); i >= 0 {
		if j := strings.IndexAny(msg[i:], "\": "); j >= 0 {
			return msg[:i] + msg[i+j:]
		}
		return msg[:i]
	}
	return msg
}

func s3ErrorCode(body []byte) string {
	var e struct {
		Code string `xml:"Code"`
	}
	if xml.Unmarshal(body, &e) != nil {
		return ""
	}
	return e.Code
}

func classify(status int, code string) Failure {
	switch code {
	case "NoSuchBucket":
		return FailNoBucket
	case "NoSuchKey":
		return failMissing
	case "AccessDenied", "InvalidAccessKeyId", "SignatureDoesNotMatch", "InvalidToken", "ExpiredToken",
		"AllAccessDisabled", "AccountProblem", "Unauthorized", "InvalidArgument":
		return FailDenied
	}
	switch status {
	case http.StatusNotFound:
		return failMissing
	case http.StatusUnauthorized, http.StatusForbidden:
		return FailDenied
	}
	return FailOther
}
