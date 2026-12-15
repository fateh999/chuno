package chuno

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/fateh999/chuno/internal/branding"
)

func TestAPIConfig(t *testing.T) {
	cfg := testConfig(t, map[string]string{"STORAGE_SETTINGS_EDITABLE": "false", "SITE_NOTICE": "Demo install"})
	h := newRouter(cfg, Options{}, nil, nil, quietLogger, nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/config", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	var got clientConfig
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	want := clientFeatures{StorageSettingsEditable: false, UpdateCheck: true, Backups: true, SetupCode: true}
	if got.Features != want {
		t.Errorf("features = %+v, want %+v", got.Features, want)
	}
	if got.SiteNotice != "Demo install" {
		t.Errorf("siteNotice = %q", got.SiteNotice)
	}
	if got.Branding != (clientBranding{StudioName: "Chuno Photos", PrimaryColor: branding.DefaultColor, ShowMadeWith: true, DashboardTheme: true}) {
		t.Errorf("branding = %+v", got.Branding)
	}
}

func withWebApp(t *testing.T, app fstest.MapFS) {
	t.Helper()
	old := webApp
	webApp = app
	t.Cleanup(func() { webApp = old })
}

func TestSPA(t *testing.T) {
	withWebApp(t, fstest.MapFS{
		"index.html":       {Data: []byte("<!doctype html>app")},
		"assets/app-1.js":  {Data: []byte("console.log(1)")},
		"favicon.svg":      {Data: []byte("<svg/>")},
		"assets/empty/x.a": {Data: []byte("x")},
	})
	h := newRouter(testConfig(t, nil), Options{}, nil, nil, quietLogger, nil)

	tests := []struct {
		method, path string
		status       int
		body         string
		cache        string
	}{
		{"GET", "/", 200, "app", "no-cache"},
		{"GET", "/dev/components", 200, "app", "no-cache"},
		{"GET", "/galleries/42/settings", 200, "app", "no-cache"},
		{"GET", "/index.html", 200, "app", "no-cache"},
		{"GET", "/assets/app-1.js", 200, "console.log(1)", "public, max-age=31536000, immutable"},
		{"GET", "/favicon.svg", 200, "<svg/>", ""},
		{"GET", "/assets/empty", 200, "app", "no-cache"},
		{"GET", "/../../etc/passwd", 200, "app", "no-cache"},
		{"GET", "/api/nope", 404, `"error"`, ""},
		{"POST", "/somewhere", 405, "", ""},
		{"GET", "/healthz", 503, `"db":"down"`, ""}, // no database in this test; proves the route isn't swallowed by the SPA
	}
	for _, tt := range tests {
		t.Run(tt.method+" "+tt.path, func(t *testing.T) {
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, httptest.NewRequest(tt.method, tt.path, nil))
			if rec.Code != tt.status {
				t.Fatalf("status = %d, want %d", rec.Code, tt.status)
			}
			if !strings.Contains(rec.Body.String(), tt.body) {
				t.Errorf("body = %q, want it to contain %q", rec.Body.String(), tt.body)
			}
			if got := rec.Header().Get("Cache-Control"); tt.cache != "" && got != tt.cache {
				t.Errorf("Cache-Control = %q, want %q", got, tt.cache)
			}
		})
	}
}

func TestSPANotBuilt(t *testing.T) {
	withWebApp(t, fstest.MapFS{})
	h := newRouter(testConfig(t, nil), Options{}, nil, nil, quietLogger, nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "make build") {
		t.Fatalf("status = %d, body = %q", rec.Code, rec.Body.String())
	}
}
