package chuno

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/config"
	"github.com/fateh999/chuno/internal/db"
	"github.com/fateh999/chuno/internal/db/dbgen"
)

func TestCSRF(t *testing.T) {
	ok := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusTeapot) })
	h := csrfProtect("https://photos.example.com")(ok)

	tests := []struct {
		name    string
		method  string
		path    string
		headers map[string]string
		want    int
	}{
		{"same-origin JSON post", "POST", "/api/login", map[string]string{"Sec-Fetch-Site": "same-origin", "Content-Type": "application/json"}, http.StatusTeapot},
		{"non-browser JSON post", "POST", "/api/login", map[string]string{"Content-Type": "application/json; charset=utf-8"}, http.StatusTeapot},
		{"cross-site post", "POST", "/api/login", map[string]string{"Sec-Fetch-Site": "cross-site", "Content-Type": "application/json"}, http.StatusForbidden},
		{"foreign Origin, no Sec-Fetch-Site", "POST", "/api/logout", map[string]string{"Origin": "https://evil.example", "Content-Type": "application/json"}, http.StatusForbidden},
		{"BASE_URL origin is trusted", "POST", "/api/login", map[string]string{"Sec-Fetch-Site": "cross-site", "Origin": "https://photos.example.com", "Content-Type": "application/json"}, http.StatusTeapot},
		{"form post to the API", "POST", "/api/login", map[string]string{"Content-Type": "application/x-www-form-urlencoded"}, http.StatusUnsupportedMediaType},
		{"text/plain post to the API", "POST", "/api/logout", map[string]string{"Content-Type": "text/plain"}, http.StatusUnsupportedMediaType},
		{"cross-site GET is fine", "GET", "/api/session", map[string]string{"Sec-Fetch-Site": "cross-site"}, http.StatusTeapot},
	}
	for _, tt := range tests {
		req := httptest.NewRequest(tt.method, tt.path, strings.NewReader("{}"))
		for k, v := range tt.headers {
			req.Header.Set(k, v)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != tt.want {
			t.Errorf("%s: status %d, want %d", tt.name, rec.Code, tt.want)
		}
	}
}

func TestSetupHiddenWhenDisabled(t *testing.T) {
	cfg := testConfig(t, map[string]string{"SETUP_CODE_ENABLED": "false"})
	h := newRouter(cfg, Options{}, nil, nil, quietLogger, auth.NewSetupCode())
	rec := postJSON(h, "/api/setup", `{}`, nil)
	if rec.Code != http.StatusNotFound {
		t.Errorf("status = %d, want 404", rec.Code)
	}
	// Owner recovery uses the setup code too, so it is off as well.
	for _, path := range []string{"/api/recover/request", "/api/recover/check", "/api/recover"} {
		if rec := postJSON(h, path, `{}`, nil); rec.Code != http.StatusNotFound {
			t.Errorf("%s status = %d, want 404", path, rec.Code)
		}
	}
}

// authTest is a router on a fresh, migrated schema.
type authTest struct {
	t      *testing.T
	pool   *pgxpool.Pool
	db     *db.DB
	cfg    *config.Config
	h      http.Handler
	setup  *auth.SetupCode
	ctx    context.Context
	ip     string
	schema string
	logs   *syncBuffer
}

// syncBuffer collects the app's logs; requests may log at the same time.
type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// newAuthTest makes the router with the test settings, plus env if given.
func newAuthTest(t *testing.T, env ...map[string]string) *authTest {
	t.Helper()
	url := testDatabaseURL(t)
	ctx := context.Background()
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	schema := "auth_test_" + hex.EncodeToString(b)
	dropSchema(t, url, schema)
	overrides := map[string]string{"DATABASE_URL": url, "DB_SCHEMA": schema}
	for _, e := range env {
		for k, v := range e {
			overrides[k] = v
		}
	}
	cfg := testConfig(t, overrides)
	if err := db.Migrate(ctx, url, schema, quietLogger); err != nil {
		t.Fatal(err)
	}
	pool, err := db.Open(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	setup, err := startSetup(ctx, cfg, pool, quietLogger)
	if err != nil || setup == nil {
		t.Fatalf("startSetup = %v, %v", setup, err)
	}
	database := db.New(pool, func(*http.Request) (string, error) { return schema, nil })
	logs := &syncBuffer{}
	logger := slog.New(slog.NewJSONHandler(logs, nil))
	return &authTest{t: t, pool: pool, db: database, cfg: cfg, h: newRouter(cfg, Options{}, database, nil, logger, setup), setup: setup, ctx: ctx, ip: "192.0.2.1:1234", schema: schema, logs: logs}
}

func postJSON(h http.Handler, path, body string, ck *http.Cookie) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if ck != nil {
		req.AddCookie(ck)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func (a *authTest) post(path, body string, ck *http.Cookie) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.RemoteAddr = a.ip
	if ck != nil {
		req.AddCookie(ck)
	}
	rec := httptest.NewRecorder()
	a.h.ServeHTTP(rec, req)
	return rec
}

func (a *authTest) session(ck *http.Cookie) sessionResponse {
	a.t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/api/session", nil)
	if ck != nil {
		req.AddCookie(ck)
	}
	rec := httptest.NewRecorder()
	a.h.ServeHTTP(rec, req)
	var s sessionResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &s) != nil {
		a.t.Fatalf("GET /api/session = %d %s", rec.Code, rec.Body.String())
	}
	return s
}

func sessionCookie(t *testing.T, rec *httptest.ResponseRecorder) *http.Cookie {
	t.Helper()
	for _, c := range rec.Result().Cookies() {
		if c.Name == auth.CookieName && c.Value != "" {
			return c
		}
	}
	t.Fatalf("no session cookie (status %d %s)", rec.Code, rec.Body.String())
	return nil
}

func setupBody(code string) string {
	b, _ := json.Marshal(setupRequest{Code: code, StudioName: "Friend Studios", Email: "owner@example.com", Password: "a long password"}) //nolint:gosec // G117: test credentials
	return string(b)
}

func errorOf(rec *httptest.ResponseRecorder) string {
	var e apiError
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	return e.Error
}

func TestSessionLifecycle(t *testing.T) {
	a := newAuthTest(t)

	if s := a.session(nil); s.User != nil || !s.SetupOpen {
		t.Fatalf("fresh install session = %+v", s)
	}

	if rec := a.post("/api/setup", setupBody("WRONG-CODE-HERE"), nil); rec.Code != http.StatusForbidden || errorOf(rec) != msgWrongCode {
		t.Errorf("wrong code: %d %s", rec.Code, rec.Body.String())
	}
	short := strings.Replace(setupBody(a.setup.String()), "a long password", "short", 1)
	if rec := a.post("/api/setup", short, nil); rec.Code != http.StatusBadRequest || errorOf(rec) != msgShortPass {
		t.Errorf("short password: %d %s", rec.Code, rec.Body.String())
	}

	rec := a.post("/api/setup", setupBody(a.setup.String()), nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("setup: %d %s", rec.Code, rec.Body.String())
	}
	ck := sessionCookie(t, rec)
	s := a.session(ck)
	if s.User == nil || s.User.Role != roleOwner || s.User.Email != "owner@example.com" || s.Checklist == nil || !s.Checklist.StudioCreated || s.Checklist.BrandingAdded {
		t.Fatalf("after setup session = %+v %+v", s.User, s.Checklist)
	}
	if s := a.session(nil); s.SetupOpen {
		t.Error("setup still open after the owner exists")
	}
	// The studio name from setup is in /api/config.
	cfgRec := httptest.NewRecorder()
	a.h.ServeHTTP(cfgRec, httptest.NewRequest(http.MethodGet, "/api/config", nil))
	if !strings.Contains(cfgRec.Body.String(), `"studioName":"Friend Studios"`) {
		t.Errorf("config = %s", cfgRec.Body.String())
	}

	// Log out: the cookie is cleared and the old one no longer works.
	rec = a.post("/api/logout", "", ck)
	if rec.Code != http.StatusNoContent || rec.Result().Cookies()[0].MaxAge >= 0 {
		t.Errorf("logout: %d %v", rec.Code, rec.Result().Cookies())
	}
	if s := a.session(ck); s.User != nil {
		t.Error("session still works after logout")
	}

	// Log in again.
	if rec := a.post("/api/login", `{"email":"owner@example.com","password":"wrong password"}`, nil); rec.Code != http.StatusUnauthorized || errorOf(rec) != msgWrongLogin {
		t.Errorf("wrong password: %d %s", rec.Code, rec.Body.String())
	}
	if rec := a.post("/api/login", `{"email":"nobody@example.com","password":"a long password"}`, nil); rec.Code != http.StatusUnauthorized || errorOf(rec) != msgWrongLogin {
		t.Errorf("unknown email: %d %s", rec.Code, rec.Body.String())
	}
	rec = a.post("/api/login", `{"email":"OWNER@example.com","password":"a long password"}`, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("login: %d %s", rec.Code, rec.Body.String())
	}
	if s := a.session(sessionCookie(t, rec)); s.User == nil || s.User.Email != "owner@example.com" {
		t.Errorf("after login session = %+v", s)
	}

	// A session past its lifetime is refused.
	_, err := a.pool.Exec(a.ctx, "UPDATE "+pgx.Identifier{a.schema}.Sanitize()+".sessions SET last_seen_at = now() - interval '31 days'")
	if err != nil {
		t.Fatal(err)
	}
	if s := a.session(sessionCookie(t, rec)); s.User != nil {
		t.Error("expired session still works")
	}
}

func TestLoginRateLimit(t *testing.T) {
	a := newAuthTest(t)
	a.ip = "198.51.100.7:999"
	for i := range auth.LoginAttempts {
		if rec := a.post("/api/login", `{"email":"x@example.com","password":"y"}`, nil); rec.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d: %d", i+1, rec.Code)
		}
	}
	rec := a.post("/api/login", `{"email":"x@example.com","password":"y"}`, nil)
	if rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") == "" || !strings.HasPrefix(errorOf(rec), "Too many tries") {
		t.Errorf("over the limit: %d %v %s", rec.Code, rec.Header(), rec.Body.String())
	}
	// Setup shares the limit, so the code can't be guessed either.
	if rec := a.post("/api/setup", setupBody("AAAA-AAAA-AAAA"), nil); rec.Code != http.StatusTooManyRequests {
		t.Errorf("setup over the limit: %d", rec.Code)
	}
	a.ip = "198.51.100.8:999"
	if rec := a.post("/api/login", `{"email":"x@example.com","password":"y"}`, nil); rec.Code != http.StatusUnauthorized {
		t.Errorf("another IP: %d", rec.Code)
	}
}

func TestOneOwner(t *testing.T) {
	a := newAuthTest(t)

	// Many setup requests at once: exactly one wins.
	code := a.setup.String()
	const n = 6
	codes := make([]int, n)
	var wg sync.WaitGroup
	for i := range n {
		wg.Go(func() {
			codes[i] = postJSON(a.h, "/api/setup", setupBody(code), nil).Code
		})
	}
	wg.Wait()
	won := 0
	for _, c := range codes {
		switch c {
		case http.StatusOK:
			won++
		case http.StatusConflict:
		default:
			t.Errorf("setup status %d", c)
		}
	}
	if won != 1 {
		t.Errorf("%d setups succeeded, want 1 (%v)", won, codes)
	}
	if rec := postJSON(a.h, "/api/setup", setupBody(code), nil); rec.Code != http.StatusConflict || errorOf(rec) != msgSetupDone {
		t.Errorf("setup after owner: %d %s", rec.Code, rec.Body.String())
	}

	// The database refuses a second owner even when the app's check is
	// skipped, including two inserts racing.
	errs := make([]error, n)
	for i := range n {
		wg.Go(func() {
			errs[i] = db.InSchema(a.ctx, a.pool, a.schema, func(q *dbgen.Queries) error {
				_, err := q.CreateUser(a.ctx, dbgen.CreateUserParams{Email: fmt.Sprintf("owner%d@example.com", i), PasswordHash: "x", Role: roleOwner})
				return err
			})
		})
	}
	wg.Wait()
	for _, err := range errs {
		var pgErr *pgconn.PgError
		if !errors.As(err, &pgErr) || pgErr.Code != "23505" {
			t.Errorf("second owner insert: %v, want unique violation", err)
		}
	}
	// Other roles are not limited.
	err := db.InSchema(a.ctx, a.pool, a.schema, func(q *dbgen.Queries) error {
		_, err := q.CreateUser(a.ctx, dbgen.CreateUserParams{Email: "member@example.com", PasswordHash: "x", Role: "member"})
		return err
	})
	if err != nil {
		t.Errorf("member insert: %v", err)
	}
}
