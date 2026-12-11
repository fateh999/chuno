// Package updates finds out whether a newer Chuno release is out.
//
// It asks GitHub's public releases API for the project's latest release.
// The request carries nothing about the install: no address, studio name or
// user data, only a generic User-Agent with the running version.
package updates

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// Repo is the project on GitHub whose releases are checked.
const Repo = "fateh999/chuno"

// Image is the Docker image every release publishes.
const Image = "ghcr.io/" + Repo

// DefaultAPI is GitHub's API address.
const DefaultAPI = "https://api.github.com"

// Timeout bounds one check, so a slow GitHub can't hold up the job queue.
const Timeout = 10 * time.Second

// releasePage is where every release's page (with its notes) lives. A URL
// from the API is only kept if it is under here, since the app links to it.
const releasePage = "https://github.com/" + Repo + "/releases/"

// maxBody is more than any release answer needs.
const maxBody = 1 << 20

// Release is the latest published release.
type Release struct {
	// Version is the release's tag, like v1.4.0.
	Version string
	// URL is the release's page on GitHub, with its notes ("What's new").
	URL string
}

// ErrNoRelease means GitHub answered but there is no published release to
// offer: no release yet (404, which a private repo also answers), or the
// latest one is a draft, a pre-release or not a version tag.
var ErrNoRelease = errors.New("no published release")

// Checker asks GitHub for the latest release.
type Checker struct {
	// API is GitHub's API address: DefaultAPI, or a fake one in tests and
	// demos.
	API string
	// Client makes the request. Its Timeout bounds the check; nil means
	// a client with Timeout.
	Client *http.Client
	// Version is the running version, sent in the User-Agent.
	Version string
}

// githubRelease is the part of GitHub's release object we read.
type githubRelease struct {
	TagName    string `json:"tag_name"`
	HTMLURL    string `json:"html_url"`
	Draft      bool   `json:"draft"`
	Prerelease bool   `json:"prerelease"`
}

// Latest returns the latest published release. It returns ErrNoRelease when
// there is none, and another error when GitHub can't be reached or answers
// something unexpected.
func (c *Checker) Latest(ctx context.Context) (Release, error) {
	client := c.Client
	if client == nil {
		client = &http.Client{Timeout: Timeout}
	}
	url := strings.TrimRight(c.API, "/") + "/repos/" + Repo + "/releases/latest"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return Release{}, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	req.Header.Set("User-Agent", UserAgent(c.Version))
	res, err := client.Do(req)
	if err != nil {
		return Release{}, fmt.Errorf("ask GitHub for the latest release: %w", err)
	}
	defer func() { _ = res.Body.Close() }()
	switch {
	case res.StatusCode == http.StatusNotFound:
		return Release{}, ErrNoRelease
	case res.StatusCode != http.StatusOK:
		return Release{}, fmt.Errorf("ask GitHub for the latest release: %s", res.Status)
	}
	var r githubRelease
	if err := json.NewDecoder(io.LimitReader(res.Body, maxBody)).Decode(&r); err != nil {
		return Release{}, fmt.Errorf("read GitHub's latest release: %w", err)
	}
	return parseRelease(r)
}

// parseRelease keeps a release only if it is published, stable, has a
// version tag and a page on the project's GitHub.
func parseRelease(r githubRelease) (Release, error) {
	if r.Draft || r.Prerelease {
		return Release{}, ErrNoRelease
	}
	v, ok := Parse(r.TagName)
	if !ok || len(v.Pre) > 0 {
		return Release{}, ErrNoRelease
	}
	if !strings.HasPrefix(r.HTMLURL, releasePage) || strings.ContainsAny(r.HTMLURL, " \"'<>") {
		return Release{}, fmt.Errorf("GitHub's latest release has an unexpected page %q", r.HTMLURL)
	}
	return Release{Version: r.TagName, URL: r.HTMLURL}, nil
}

// UserAgent is the User-Agent of every check: the app and its version only.
func UserAgent(version string) string {
	if version == "" {
		version = "dev"
	}
	return "chuno/" + version
}
