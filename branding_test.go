package chuno

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"image"
	"image/png"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/branding"
)

func (a *authTest) branding(ck *http.Cookie) brandingResponse {
	a.t.Helper()
	rec := a.get("/api/branding", ck)
	var b brandingResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &b) != nil {
		a.t.Fatalf("GET /api/branding = %d %s", rec.Code, rec.Body.String())
	}
	return b
}

func (a *authTest) config() clientBranding {
	a.t.Helper()
	rec := a.get("/api/config", nil)
	var c clientConfig
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &c) != nil {
		a.t.Fatalf("GET /api/config = %d %s", rec.Code, rec.Body.String())
	}
	return c.Branding
}

func brandingBody(s brandingSettings) string {
	b, _ := json.Marshal(s)
	return string(b)
}

func TestBrandingSave(t *testing.T) {
	a := newAuthTest(t)
	if c := a.config(); c.StudioName != "Chuno Photos" || !c.ShowMadeWith || !c.DashboardTheme {
		t.Errorf("config before setup = %+v", c)
	}
	owner := a.owner()
	b := a.branding(owner)
	want := brandingSettings{StudioName: "Friend Studios", PrimaryColor: branding.DefaultColor, ShowMadeWith: true, DashboardTheme: true}
	if b.brandingSettings != want || b.LogoURL != "" || b.LinkAddress != "localhost:8080" || b.StorageReady {
		t.Errorf("defaults = %+v", b)
	}
	if a.session(owner).Checklist.BrandingAdded {
		t.Error("checklist: branding added before saving")
	}

	// Nothing is stored for a bad field.
	bad := []struct {
		s     brandingSettings
		field string
	}{
		{brandingSettings{StudioName: " ", PrimaryColor: "#000000"}, "studioName"},
		{brandingSettings{StudioName: "X", PrimaryColor: "yellow"}, "primaryColor"},
		{brandingSettings{StudioName: "X", PrimaryColor: "#000000", WhatsApp: "98765 43210"}, "whatsapp"},
		{brandingSettings{StudioName: "X", PrimaryColor: "#000000", LogoKey: "galleries/1/photo.jpg"}, "logo"},
	}
	for _, tt := range bad {
		rec := a.post("/api/branding", brandingBody(tt.s), owner)
		var e apiError
		_ = json.Unmarshal(rec.Body.Bytes(), &e)
		if rec.Code/100 != 4 || e.Field != tt.field {
			t.Errorf("%+v: %d %s", tt.s, rec.Code, rec.Body.String())
		}
	}
	if a.session(owner).Checklist.BrandingAdded {
		t.Error("checklist: a refused save counted")
	}

	// Everything but a logo works without storage.
	rec := a.post("/api/branding", brandingBody(brandingSettings{
		StudioName: " Friend Studios Goa ", PrimaryColor: "#ffff00", WhatsApp: "+91 98765-43210",
		ShowMadeWith: false, DashboardTheme: false,
	}), owner)
	if rec.Code != http.StatusOK {
		t.Fatalf("save = %d %s", rec.Code, rec.Body.String())
	}
	want = brandingSettings{StudioName: "Friend Studios Goa", PrimaryColor: "#FFFF00", WhatsApp: "+919876543210"}
	if got := a.branding(owner).brandingSettings; got != want {
		t.Errorf("saved = %+v, want %+v", got, want)
	}
	if c := a.config(); c != (clientBranding{StudioName: "Friend Studios Goa", PrimaryColor: "#FFFF00", WhatsApp: "+919876543210"}) {
		t.Errorf("config = %+v", c)
	}
	if !a.session(owner).Checklist.BrandingAdded {
		t.Error("checklist: branding not added after saving")
	}
	if rec := a.post("/api/branding/logo", `{"contentType":"image/png","size":100}`, owner); rec.Code != http.StatusConflict || errorOf(rec) != msgLogoNoStorage {
		t.Errorf("logo without storage: %d %s", rec.Code, rec.Body.String())
	}

	// Only the owner.
	for _, role := range []string{auth.RoleEditor, auth.RoleUploader} {
		ck := a.withRole(role+"@example.com", role)
		for _, rec := range []*http.Response{
			a.get("/api/branding", ck).Result(),
			a.post("/api/branding", brandingBody(want), ck).Result(),
			a.post("/api/branding/logo", `{"contentType":"image/png","size":100}`, ck).Result(),
		} {
			if rec.StatusCode != http.StatusForbidden {
				t.Errorf("%s: %s %s = %d", role, rec.Request.Method, rec.Request.URL.Path, rec.StatusCode)
			}
		}
	}
	if rec := a.get("/api/branding", nil); rec.Code != http.StatusUnauthorized {
		t.Errorf("signed out = %d", rec.Code)
	}
}

func logoPNG(t *testing.T) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 8, 8))); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// uploadLogo does what the Branding page does: asks for an upload link and
// PUTs the file straight to the bucket. It returns the key to save.
func (a *authTest) uploadLogo(ck *http.Cookie, contentType string, data []byte) string {
	a.t.Helper()
	body, _ := json.Marshal(logoUploadRequest{ContentType: contentType, Size: int64(len(data))})
	rec := a.post("/api/branding/logo", string(body), ck)
	var up logoUploadResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &up) != nil {
		a.t.Fatalf("POST /api/branding/logo = %d %s", rec.Code, rec.Body.String())
	}
	req, _ := http.NewRequestWithContext(a.ctx, http.MethodPut, up.UploadURL, bytes.NewReader(data))
	req.Header.Set("Content-Type", up.ContentType)
	resp, err := http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		a.t.Fatalf("PUT logo = %v %v", resp, err)
	}
	_ = resp.Body.Close()
	return up.Key
}

func fetch(t *testing.T, link string) (int, http.Header, []byte) {
	t.Helper()
	req, _ := http.NewRequestWithContext(context.Background(), http.MethodGet, link, nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	body, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, resp.Header, body
}

func TestBrandingLogo(t *testing.T) {
	s3 := testS3(t)
	a := newAuthTest(t, map[string]string{
		"S3_ENDPOINT": s3.Endpoint, "S3_BUCKET": s3.Bucket, "S3_ACCESS_KEY_ID": s3.AccessKeyID,
		"S3_SECRET_ACCESS_KEY": s3.SecretAccessKey, "STORAGE_PREFIX": "chuno-test/" + randomFolder(),
	})
	owner := a.owner()
	if !a.branding(owner).StorageReady {
		t.Fatal("storage not ready")
	}
	for body, msg := range map[string]string{
		`{"contentType":"image/jpeg","size":100}`:    msgLogoType,
		`{"contentType":"text/html","size":100}`:     msgLogoType,
		`{"contentType":"image/png","size":2000000}`: msgLogoTooBig,
		`{"contentType":"image/png","size":0}`:       msgLogoTooBig,
	} {
		if rec := a.post("/api/branding/logo", body, owner); rec.Code != http.StatusBadRequest || errorOf(rec) != msg {
			t.Errorf("%s: %d %s", body, rec.Code, rec.Body.String())
		}
	}

	settings := brandingSettings{StudioName: "Friend Studios", PrimaryColor: "#4355B9", ShowMadeWith: true, DashboardTheme: true}
	save := func(key string) (int, string) {
		s := settings
		s.LogoKey = key
		rec := a.post("/api/branding", brandingBody(s), owner)
		return rec.Code, errorOf(rec)
	}

	// A PNG: uploaded straight to the bucket, checked, then served with a
	// signed link that downloads rather than opens.
	img := logoPNG(t)
	pngKey := a.uploadLogo(owner, branding.TypePNG, img)
	if !strings.HasPrefix(pngKey, "branding/logo-") || !strings.HasSuffix(pngKey, ".png") {
		t.Errorf("key = %s", pngKey)
	}
	if code, msg := save(pngKey); code != http.StatusOK {
		t.Fatalf("save PNG = %d %s", code, msg)
	}
	c := a.config()
	if c.LogoURL == "" || c.LogoURL != a.config().LogoURL {
		t.Errorf("logo link missing or not stable: %q", c.LogoURL)
	}
	if code, h, body := fetch(t, c.LogoURL); code != http.StatusOK || !bytes.Equal(body, img) || h.Get("Content-Type") != branding.TypePNG {
		t.Errorf("logo link: %d %s %d bytes", code, h.Get("Content-Type"), len(body))
	}

	// An SVG with a script is refused, deleted, and the PNG stays.
	evil := a.uploadLogo(owner, branding.TypeSVG, []byte(`<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>`))
	if code, msg := save(evil); code != http.StatusBadRequest || msg != msgLogoUnsafe {
		t.Errorf("unsafe SVG: %d %s", code, msg)
	}
	if a.branding(owner).LogoKey != pngKey {
		t.Error("the refused SVG replaced the logo")
	}
	// A PNG uploaded under an .svg key is refused too (the type is the key's).
	if code, msg := save(a.uploadLogo(owner, branding.TypeSVG, img)); code != http.StatusBadRequest || msg != msgLogoUnsafe {
		t.Errorf("PNG as SVG: %d %s", code, msg)
	}
	// A key that was never uploaded to.
	if code, msg := save("branding/logo-0123456789abcdef.png"); code != http.StatusBadRequest || msg != msgLogoMissing {
		t.Errorf("missing upload: %d %s", code, msg)
	}

	// A clean SVG replaces the PNG, which is deleted from the bucket.
	svg := []byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>`)
	svgKey := a.uploadLogo(owner, branding.TypeSVG, svg)
	if code, msg := save(svgKey); code != http.StatusOK {
		t.Fatalf("save SVG = %d %s", code, msg)
	}
	if code, _, _ := fetch(t, c.LogoURL); code != http.StatusNotFound {
		t.Errorf("old PNG still in the bucket: %d", code)
	}
	svgURL := a.config().LogoURL
	code, h, body := fetch(t, svgURL)
	if code != http.StatusOK || !bytes.Equal(body, svg) || h.Get("Content-Type") != branding.TypeSVG || h.Get("Content-Disposition") != "attachment" {
		t.Errorf("SVG link: %d %v", code, h)
	}

	// Saving other fields keeps the logo; removing it deletes the file.
	if code, msg := save(svgKey); code != http.StatusOK || a.branding(owner).LogoKey != svgKey {
		t.Errorf("save again: %d %s", code, msg)
	}
	if code, msg := save(""); code != http.StatusOK || a.config().LogoURL != "" {
		t.Errorf("remove: %d %s", code, msg)
	}
	if code, _, _ := fetch(t, svgURL); code != http.StatusNotFound {
		t.Errorf("removed SVG still in the bucket: %d", code)
	}
}

// randomFolder keeps test runs from sharing files.
func randomFolder() string {
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
