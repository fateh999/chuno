// Package storage talks to the studio's private S3-compatible bucket.
//
// Photos never pass through the server: browsers upload with signed PUT links
// and phones load with signed GET links, both made here. Links are always
// signed on the provider's S3 API address. There is no public-URL option.
package storage

import (
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
)

// Provider is what the photographer picked on the Storage page. It only
// changes the region and URL style; every provider speaks S3.
type Provider string

// Providers in the picker.
const (
	ProviderR2    Provider = "r2"
	ProviderS3    Provider = "s3"
	ProviderOther Provider = "other"
)

// ValidProvider reports whether p is one of the picker's providers.
func ValidProvider(p Provider) bool {
	return p == ProviderR2 || p == ProviderS3 || p == ProviderOther
}

// GuessProvider picks the provider from an endpoint, for storage set with
// S3_ENDPOINT.
func GuessProvider(endpoint string) Provider {
	u, err := url.Parse(endpoint)
	if err != nil {
		return ProviderOther
	}
	host := strings.ToLower(u.Hostname())
	switch {
	case strings.HasSuffix(host, ".r2.cloudflarestorage.com"):
		return ProviderR2
	case host == "s3.amazonaws.com" || strings.HasSuffix(host, ".amazonaws.com"):
		return ProviderS3
	}
	return ProviderOther
}

// Bucket is one bucket and the keys to use it.
type Bucket struct {
	Provider Provider
	// Endpoint is the S3 API address, scheme://host[:port], no path.
	Endpoint string
	Region   string
	Name     string
	// Prefix is the folder inside the bucket for every Chuno file, without
	// leading or trailing slashes. Empty means the bucket root.
	Prefix          string
	AccessKeyID     string
	SecretAccessKey string
}

// Errors from CheckEndpoint and CheckBucketName.
var (
	ErrEndpoint   = errors.New("storage: endpoint must be http(s)://host with no path")
	ErrBucketName = errors.New("storage: bucket names are 3 to 63 lowercase letters, digits, dots or dashes")
)

var bucketName = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$`)

// CheckBucketName follows the S3 naming rules.
func CheckBucketName(name string) error {
	if !bucketName.MatchString(name) || strings.Contains(name, "..") {
		return ErrBucketName
	}
	return nil
}

// CheckEndpoint returns the endpoint as scheme://host[:port], or ErrEndpoint.
// The bucket goes in its own field, so a path is refused.
func CheckEndpoint(endpoint string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(endpoint))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil ||
		strings.Trim(u.Path, "/") != "" || u.RawQuery != "" || u.Fragment != "" {
		return "", ErrEndpoint
	}
	return u.Scheme + "://" + strings.ToLower(u.Host), nil
}

// regionInHost finds the region in addresses like s3.eu-central-1.example.com
// or s3-us-west-2.amazonaws.com.
var regionInHost = regexp.MustCompile(`(?:^|\.)s3[.-]([a-z]{2}(?:-[a-z0-9]+)+)\.`)

// RegionFor picks the signing region. R2 always uses "auto". Others take the
// region from the address when it has one, and us-east-1 (which every
// S3-compatible service accepts when it has no regions) otherwise.
func RegionFor(p Provider, endpoint string) string {
	if p == ProviderR2 {
		return "auto"
	}
	u, err := url.Parse(endpoint)
	if err == nil {
		if m := regionInHost.FindStringSubmatch(strings.ToLower(u.Hostname())); m != nil {
			return m[1]
		}
	}
	return "us-east-1"
}

// virtualHosted reports whether links put the bucket in the host name. Amazon
// S3 wants that; R2, MinIO and most others take the bucket in the path. A
// bucket with dots can't go in an https host name (the certificate won't
// match), so it always goes in the path.
func (b *Bucket) virtualHosted() bool {
	return b.Provider == ProviderS3 && !strings.Contains(b.Name, ".")
}

// objectURL is the object's address on the S3 API. key is relative to the
// prefix and is URI-encoded the way S3 signatures expect.
func (b *Bucket) objectURL(key string) (*url.URL, error) {
	key = strings.Trim(key, "/")
	if key == "" {
		return nil, errors.New("storage: empty key")
	}
	for _, part := range strings.Split(key, "/") {
		if part == "" || part == "." || part == ".." {
			return nil, fmt.Errorf("storage: bad key %q", key)
		}
	}
	full := key
	if b.Prefix != "" {
		full = b.Prefix + "/" + key
	}
	u, err := url.Parse(b.Endpoint)
	if err != nil {
		return nil, err
	}
	path := "/" + full
	if b.virtualHosted() {
		u.Host = b.Name + "." + u.Host
	} else {
		path = "/" + b.Name + path
	}
	u.Path = path
	u.RawPath = escapePath(path)
	return u, nil
}

// bucketURL is the bucket's own address on the S3 API, for listing.
func (b *Bucket) bucketURL() (*url.URL, error) {
	u, err := url.Parse(b.Endpoint)
	if err != nil {
		return nil, err
	}
	path := "/"
	if b.virtualHosted() {
		u.Host = b.Name + "." + u.Host
	} else {
		path = "/" + b.Name
	}
	u.Path = path
	u.RawPath = escapePath(path)
	return u, nil
}

// escapePath encodes every byte except unreserved characters and slashes, as
// SigV4 for S3 requires.
func escapePath(p string) string {
	var sb strings.Builder
	for i := 0; i < len(p); i++ {
		c := p[i]
		if c == '/' || c == '-' || c == '_' || c == '.' || c == '~' ||
			('a' <= c && c <= 'z') || ('A' <= c && c <= 'Z') || ('0' <= c && c <= '9') {
			sb.WriteByte(c)
			continue
		}
		fmt.Fprintf(&sb, "%%%02X", c)
	}
	return sb.String()
}
