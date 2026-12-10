package chuno

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"

	"github.com/fateh999/chuno/internal/config"
)

func testEnv(overrides map[string]string) func(string) string {
	base := map[string]string{
		"BASE_URL":     "http://localhost:8080",
		"DATABASE_URL": "postgres://chuno:chuno@localhost:5432/chuno",
		"SECRET_KEY":   "0123456789abcdef0123456789abcdef",
	}
	for k, v := range overrides {
		base[k] = v
	}
	return func(k string) string { return base[k] }
}

func testConfig(t *testing.T, overrides map[string]string) *config.Config {
	t.Helper()
	cfg, err := config.Load(testEnv(overrides))
	if err != nil {
		t.Fatal(err)
	}
	return cfg
}

var quietLogger = slog.New(slog.NewTextHandler(io.Discard, nil))

func TestHealthz(t *testing.T) {
	h := newRouter(testConfig(t, nil), Options{}, quietLogger)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
		t.Errorf("Content-Type = %q", ct)
	}
	var body struct {
		OK      bool   `json:"ok"`
		Version string `json:"version"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if !body.OK || body.Version != "dev" {
		t.Errorf("body = %+v", body)
	}
}

func TestHooksAreWired(t *testing.T) {
	var order []string
	opts := Options{
		Middleware: []func(http.Handler) http.Handler{
			func(next http.Handler) http.Handler {
				return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					order = append(order, "first")
					next.ServeHTTP(w, r)
				})
			},
			func(next http.Handler) http.Handler {
				return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if r.URL.Path == "/blocked" {
						http.Error(w, "blocked", http.StatusForbidden)
						return
					}
					order = append(order, "second")
					next.ServeHTTP(w, r)
				})
			},
		},
		ExtraRoutes: func(r chi.Router) {
			r.Get("/extra", func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, "extra") })
			r.Get("/blocked", func(http.ResponseWriter, *http.Request) {})
		},
	}
	h := newRouter(testConfig(t, nil), opts, quietLogger)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/extra", nil))
	if rec.Code != http.StatusOK || rec.Body.String() != "extra" {
		t.Errorf("/extra = %d %q", rec.Code, rec.Body.String())
	}
	if strings.Join(order, ",") != "first,second" {
		t.Errorf("middleware order = %v", order)
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/blocked", nil))
	if rec.Code != http.StatusForbidden {
		t.Errorf("/blocked = %d, want 403 from middleware", rec.Code)
	}
}

func TestClientIP(t *testing.T) {
	tests := []struct {
		name    string
		trusted bool
		want    string
	}{
		{"no proxy ignores forwarded headers", false, "203.0.113.9"},
		{"trusted proxy uses the hop it added", true, "198.51.100.7"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var got string
			h := clientIP(tt.trusted)(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
				got = middleware.GetClientIP(r.Context())
			}))
			req := httptest.NewRequest(http.MethodGet, "/", nil)
			req.RemoteAddr = "203.0.113.9:4000"
			// The visitor sent a fake first entry; the proxy appended the real one.
			req.Header.Set("X-Forwarded-For", "10.0.0.1, 198.51.100.7")
			h.ServeHTTP(httptest.NewRecorder(), req)
			if got != tt.want {
				t.Errorf("client IP = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestDefaultHooks(t *testing.T) {
	cfg := testConfig(t, map[string]string{"DB_SCHEMA": "studio_a", "MAX_ACTIVE_GALLERIES": "5"})
	opts := Options{}.withDefaults(cfg)
	req := httptest.NewRequest(http.MethodGet, "/", nil)

	schema, err := opts.StudioResolver(req)
	if err != nil || schema != "studio_a" {
		t.Errorf("StudioResolver = %q, %v", schema, err)
	}
	limits, err := opts.Limits(req)
	if err != nil || limits != (Limits{MaxActiveGalleries: 5}) {
		t.Errorf("Limits = %+v, %v", limits, err)
	}
}

func TestCustomHooksKept(t *testing.T) {
	opts := Options{
		StudioResolver: func(*http.Request) (string, error) { return "custom", nil },
		Limits:         func(*http.Request) (Limits, error) { return Limits{MaxStorageGB: 1}, nil },
	}.withDefaults(testConfig(t, nil))
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	if s, _ := opts.StudioResolver(req); s != "custom" {
		t.Errorf("StudioResolver replaced: %q", s)
	}
	if l, _ := opts.Limits(req); l.MaxStorageGB != 1 {
		t.Errorf("Limits replaced: %+v", l)
	}
}

func TestRunVersionNeedsNoSettings(t *testing.T) {
	var out, errOut bytes.Buffer
	code := run(context.Background(), []string{"version"}, func(string) string { return "" }, &out, &errOut, Options{})
	if code != 0 || strings.TrimSpace(out.String()) != "dev" {
		t.Errorf("code = %d, out = %q, err = %q", code, out.String(), errOut.String())
	}
}

func TestRunMissingBaseURL(t *testing.T) {
	for _, cmd := range [][]string{nil, {"serve"}, {"migrate"}} {
		var out, errOut bytes.Buffer
		code := run(context.Background(), cmd, testEnv(map[string]string{"BASE_URL": ""}), &out, &errOut, Options{})
		if code != 1 {
			t.Errorf("%v: code = %d, want 1", cmd, code)
		}
		if errOut.String() != "BASE_URL is required\n" {
			t.Errorf("%v: stderr = %q, want one line", cmd, errOut.String())
		}
	}
}

func TestRunUnknownCommand(t *testing.T) {
	var out, errOut bytes.Buffer
	if code := run(context.Background(), []string{"nope"}, testEnv(nil), &out, &errOut, Options{}); code != 2 {
		t.Errorf("code = %d, want 2", code)
	}
	if !strings.Contains(errOut.String(), `unknown command "nope"`) {
		t.Errorf("stderr = %q", errOut.String())
	}
}

func TestServeAndGracefulShutdown(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	_ = ln.Close()
	old := listenAddr
	listenAddr = addr
	t.Cleanup(func() { listenAddr = old })

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan int, 1)
	go func() { done <- run(ctx, nil, testEnv(nil), io.Discard, io.Discard, Options{}) }()

	var resp *http.Response
	for i := 0; i < 50; i++ {
		resp, err = http.Get("http://" + addr + "/healthz")
		if err == nil {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err != nil {
		t.Fatalf("server never answered: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Errorf("status = %d", resp.StatusCode)
	}

	cancel()
	select {
	case code := <-done:
		if code != 0 {
			t.Errorf("exit code = %d, want 0", code)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("server did not shut down")
	}
}
