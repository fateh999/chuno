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
	"os"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/fateh999/chuno/internal/config"
	"github.com/fateh999/chuno/internal/db"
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

// testDatabaseURL returns TEST_DATABASE_URL, or skips the test without it.
func testDatabaseURL(t *testing.T) string {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping Postgres test")
	}
	return url
}

type healthBody struct {
	OK      bool   `json:"ok"`
	Version string `json:"version"`
	DB      string `json:"db"`
}

func getHealthz(t *testing.T, database *db.DB) (int, healthBody) {
	t.Helper()
	h := newRouter(testConfig(t, nil), Options{}, database, nil, quietLogger, nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
		t.Errorf("Content-Type = %q", ct)
	}
	var body healthBody
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	return rec.Code, body
}

func TestHealthzDBDown(t *testing.T) {
	// Nothing listens on port 1, so the database is down.
	pool, err := pgxpool.New(context.Background(), "postgres://chuno@127.0.0.1:1/chuno?connect_timeout=1")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	code, body := getHealthz(t, db.New(pool, nil))
	if code != http.StatusServiceUnavailable || body.OK || body.DB != "down" || body.Version != "dev" {
		t.Errorf("status = %d, body = %+v", code, body)
	}
}

func TestHealthzDBOK(t *testing.T) {
	pool, err := db.Open(context.Background(), testDatabaseURL(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	code, body := getHealthz(t, db.New(pool, nil))
	if code != http.StatusOK || !body.OK || body.DB != "ok" || body.Version != "dev" {
		t.Errorf("status = %d, body = %+v", code, body)
	}
}

func TestRunMigrateUnknownSubcommand(t *testing.T) {
	var out, errOut bytes.Buffer
	if code := run(context.Background(), []string{"migrate", "down"}, testEnv(nil), &out, &errOut, Options{}); code != 2 {
		t.Errorf("code = %d, want 2", code)
	}
	if !strings.Contains(errOut.String(), `unknown migrate command "down"`) {
		t.Errorf("stderr = %q", errOut.String())
	}
}

func TestRunMigrate(t *testing.T) {
	env := testEnv(map[string]string{"DATABASE_URL": testDatabaseURL(t), "DB_SCHEMA": "chuno_run_migrate_test"})
	dropSchema(t, env("DATABASE_URL"), "chuno_run_migrate_test")

	// Fresh database, then up to date, then status.
	for _, args := range [][]string{{"migrate"}, {"migrate"}, {"migrate", "status"}} {
		var out, errOut bytes.Buffer
		if code := run(context.Background(), args, env, &out, &errOut, Options{}); code != 0 {
			t.Fatalf("%v: code = %d, stderr = %s", args, code, errOut.String())
		}
		if args[len(args)-1] == "status" && !strings.Contains(out.String(), "applied") {
			t.Errorf("status output:\n%s", out.String())
		}
	}
}

func TestRunBadDatabase(t *testing.T) {
	env := testEnv(map[string]string{"DATABASE_URL": "postgres://chuno@127.0.0.1:1/chuno?connect_timeout=1"})
	var out, errOut bytes.Buffer
	if code := run(context.Background(), []string{"serve"}, env, &out, &errOut, Options{}); code != 1 {
		t.Errorf("code = %d, want 1", code)
	}
	if lines := strings.Count(errOut.String(), "\n"); lines != 1 || !strings.HasPrefix(errOut.String(), "can't reach the database") {
		t.Errorf("stderr = %q, want one line", errOut.String())
	}
}

// dropSchema drops schema now and after the test.
func dropSchema(t *testing.T, url, schema string) {
	t.Helper()
	drop := func() {
		pool, err := pgxpool.New(context.Background(), url)
		if err != nil {
			t.Fatal(err)
		}
		defer pool.Close()
		if _, err := pool.Exec(context.Background(), "DROP SCHEMA IF EXISTS "+schema+" CASCADE"); err != nil {
			t.Fatal(err)
		}
	}
	drop()
	t.Cleanup(drop)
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
	h := newRouter(testConfig(t, nil), opts, nil, nil, quietLogger, nil)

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
	env := testEnv(map[string]string{"DATABASE_URL": testDatabaseURL(t), "DB_SCHEMA": "chuno_serve_test"})
	dropSchema(t, env("DATABASE_URL"), "chuno_serve_test")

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
	go func() { done <- run(ctx, nil, env, io.Discard, io.Discard, Options{}) }()

	// Start-up runs every migration first: give a busy CI machine time.
	var resp *http.Response
	for deadline := time.Now().Add(15 * time.Second); ; {
		resp, err = http.Get("http://" + addr + "/healthz")
		if err == nil || time.Now().After(deadline) {
			break
		}
		time.Sleep(50 * time.Millisecond)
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
