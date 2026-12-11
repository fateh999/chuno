package updates

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const pageV140 = "https://github.com/fateh999/chuno/releases/tag/v1.4.0"

// fakeGitHub answers the latest-release path with status and body, and
// records the request it got.
func fakeGitHub(t *testing.T, status int, body string) (*Checker, *http.Request) {
	t.Helper()
	got := &http.Request{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		*got = *r.Clone(context.Background())
		if r.URL.Path != "/repos/fateh999/chuno/releases/latest" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	return &Checker{API: srv.URL + "/", Client: srv.Client(), Version: "v1.3.2"}, got
}

func release(tag string, draft, pre bool) string {
	b := func(v bool) string {
		if v {
			return "true"
		}
		return "false"
	}
	return `{"tag_name":"` + tag + `","html_url":"https://github.com/fateh999/chuno/releases/tag/` + tag +
		`","draft":` + b(draft) + `,"prerelease":` + b(pre) + `,"body":"notes","assets":[]}`
}

func TestLatest(t *testing.T) {
	tests := []struct {
		name   string
		status int
		body   string
		want   Release
		err    error
	}{
		{"newer", 200, release("v1.4.0", false, false), Release{"v1.4.0", pageV140}, nil},
		{"same", 200, release("v1.3.2", false, false), Release{"v1.3.2", "https://github.com/fateh999/chuno/releases/tag/v1.3.2"}, nil},
		{"older", 200, release("v1.2.0", false, false), Release{"v1.2.0", "https://github.com/fateh999/chuno/releases/tag/v1.2.0"}, nil},
		{"prerelease", 200, release("v1.5.0-rc.1", false, true), Release{}, ErrNoRelease},
		{"pre-release tag not marked", 200, release("v1.5.0-rc.1", false, false), Release{}, ErrNoRelease},
		{"draft", 200, release("v1.5.0", true, false), Release{}, ErrNoRelease},
		{"not a version", 200, release("nightly", false, false), Release{}, ErrNoRelease},
		// A private repo or one with no release yet.
		{"404", 404, `{"message":"Not Found"}`, Release{}, ErrNoRelease},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c, _ := fakeGitHub(t, tt.status, tt.body)
			got, err := c.Latest(context.Background())
			if !errors.Is(err, tt.err) || got != tt.want {
				t.Errorf("Latest = %+v, %v; want %+v, %v", got, err, tt.want, tt.err)
			}
		})
	}
}

func TestLatestFails(t *testing.T) {
	tests := []struct {
		name   string
		status int
		body   string
	}{
		{"bad JSON", 200, `{"tag_name":`},
		{"not JSON", 200, `<html>rate limited</html>`},
		{"server error", 502, `bad gateway`},
		{"rate limited", 403, `{"message":"API rate limit exceeded"}`},
		{"other page", 200, `{"tag_name":"v1.4.0","html_url":"https://evil.example/releases/tag/v1.4.0"}`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c, _ := fakeGitHub(t, tt.status, tt.body)
			got, err := c.Latest(context.Background())
			if err == nil || errors.Is(err, ErrNoRelease) || got != (Release{}) {
				t.Errorf("Latest = %+v, %v; want a failure", got, err)
			}
		})
	}
}

func TestLatestTimeout(t *testing.T) {
	block := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		select {
		case <-block:
		case <-r.Context().Done():
		}
	}))
	t.Cleanup(srv.Close)
	t.Cleanup(func() { close(block) })
	c := &Checker{API: srv.URL, Client: &http.Client{Timeout: 50 * time.Millisecond}, Version: "v1.3.2"}
	start := time.Now()
	_, err := c.Latest(context.Background())
	if err == nil || errors.Is(err, ErrNoRelease) {
		t.Errorf("Latest = %v, want a timeout", err)
	}
	if d := time.Since(start); d > 5*time.Second {
		t.Errorf("Latest took %v", d)
	}
}

func TestLatestUnreachable(t *testing.T) {
	// Nothing listens on port 1.
	c := &Checker{API: "http://127.0.0.1:1", Version: "v1.3.2"}
	if _, err := c.Latest(context.Background()); err == nil || errors.Is(err, ErrNoRelease) {
		t.Errorf("Latest = %v, want a failure", err)
	}
}

// The request names the app and its version, and nothing about the install.
func TestLatestRequest(t *testing.T) {
	c, got := fakeGitHub(t, 200, release("v1.4.0", false, false))
	if _, err := c.Latest(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got.Method != http.MethodGet || got.URL.Path != "/repos/fateh999/chuno/releases/latest" || got.URL.RawQuery != "" {
		t.Errorf("request = %s %s", got.Method, got.URL)
	}
	if ua := got.Header.Get("User-Agent"); ua != "chuno/v1.3.2" {
		t.Errorf("User-Agent = %q", ua)
	}
	allowed := map[string]bool{"User-Agent": true, "Accept": true, "X-Github-Api-Version": true, "Accept-Encoding": true}
	for name := range got.Header {
		if !allowed[name] {
			t.Errorf("unexpected header %s: %q", name, got.Header.Get(name))
		}
	}
	if got.Header.Get("Cookie") != "" || got.Header.Get("Authorization") != "" || got.Header.Get("Referer") != "" {
		t.Error("the request carries credentials or a referer")
	}
}

func TestUserAgent(t *testing.T) {
	if got := UserAgent(""); got != "chuno/dev" {
		t.Errorf("UserAgent(\"\") = %q", got)
	}
	if got := UserAgent("v1.4.0"); !strings.HasPrefix(got, "chuno/") {
		t.Errorf("UserAgent = %q", got)
	}
}
