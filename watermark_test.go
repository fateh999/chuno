package chuno

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/fateh999/chuno/internal/auth"
)

func (a *authTest) watermark(ck *http.Cookie) watermarkSettings {
	a.t.Helper()
	rec := a.get("/api/watermark", ck)
	var w watermarkSettings
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &w) != nil {
		a.t.Fatalf("GET /api/watermark = %d %s", rec.Code, rec.Body.String())
	}
	return w
}

func (a *authTest) configWatermark() watermarkSettings {
	a.t.Helper()
	rec := a.get("/api/config", nil)
	var c clientConfig
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &c) != nil {
		a.t.Fatalf("GET /api/config = %d %s", rec.Code, rec.Body.String())
	}
	return c.Watermark
}

func watermarkBody(w watermarkSettings) string {
	b, _ := json.Marshal(w)
	return string(b)
}

func TestWatermarkSave(t *testing.T) {
	a := newAuthTest(t)
	if got := a.configWatermark(); got != defaultWatermark("Chuno Photos") {
		t.Errorf("config before setup = %+v", got)
	}
	owner := a.owner()

	// Unsaved, the text is the studio name in capitals.
	want := defaultWatermark("Friend Studios")
	if want.Text != "FRIEND STUDIOS" {
		t.Fatalf("default text = %q", want.Text)
	}
	if got := a.watermark(owner); got != want {
		t.Errorf("defaults = %+v, want %+v", got, want)
	}
	if got := a.configWatermark(); got != want {
		t.Errorf("config defaults = %+v, want %+v", got, want)
	}

	// Nothing is stored for a bad field.
	ok := watermarkSettings{Content: "both", Text: "© Friend Studios", Position: "top-left", Repeat: true, Size: "large", Opacity: 30, Color: "studio"}
	bad := []struct {
		edit  func(*watermarkSettings)
		field string
	}{
		{func(w *watermarkSettings) { w.Content = "photo" }, "content"},
		{func(w *watermarkSettings) { w.Position = "top" }, "position"},
		{func(w *watermarkSettings) { w.Size = "huge" }, "size"},
		{func(w *watermarkSettings) { w.Color = "#FF0000" }, "color"},
		{func(w *watermarkSettings) { w.Opacity = 5 }, "opacity"},
		{func(w *watermarkSettings) { w.Opacity = 101 }, "opacity"},
		{func(w *watermarkSettings) { w.Text = "  " }, "text"},
		{func(w *watermarkSettings) { w.Text = "12345678901234567890123456789012345678901" }, "text"},
	}
	for _, tt := range bad {
		w := ok
		tt.edit(&w)
		rec := a.post("/api/watermark", watermarkBody(w), owner)
		var e apiError
		_ = json.Unmarshal(rec.Body.Bytes(), &e)
		if rec.Code != http.StatusBadRequest || e.Field != tt.field {
			t.Errorf("%+v: %d %s", w, rec.Code, rec.Body.String())
		}
	}
	if got := a.watermark(owner); got != want {
		t.Errorf("after refused saves = %+v", got)
	}

	// A save shows on every client link at once, through /api/config.
	rec := a.post("/api/watermark", watermarkBody(watermarkSettings{
		Content: "both", Text: "  © Friend Studios ", Position: "top-left", Repeat: true, Size: "large", Opacity: 30, Color: "studio",
	}), owner)
	if rec.Code != http.StatusOK {
		t.Fatalf("save = %d %s", rec.Code, rec.Body.String())
	}
	var saved watermarkSettings
	_ = json.Unmarshal(rec.Body.Bytes(), &saved)
	if saved != ok {
		t.Errorf("save answered %+v, want %+v", saved, ok)
	}
	if got := a.watermark(owner); got != ok {
		t.Errorf("saved = %+v, want %+v", got, ok)
	}
	if got := a.configWatermark(); got != ok {
		t.Errorf("config = %+v, want %+v", got, ok)
	}

	// A logo-only watermark needs no text; the studio name stands in.
	logoOnly := watermarkSettings{Content: "logo", Position: "center", Size: "small", Opacity: 90, Color: "black"}
	if rec := a.post("/api/watermark", watermarkBody(logoOnly), owner); rec.Code != http.StatusOK {
		t.Fatalf("logo only = %d %s", rec.Code, rec.Body.String())
	}
	logoOnly.Text = "FRIEND STUDIOS"
	if got := a.configWatermark(); got != logoOnly {
		t.Errorf("logo only = %+v", got)
	}

	// Only the owner.
	for _, role := range []string{auth.RoleEditor, auth.RoleUploader} {
		ck := a.withRole(role+"@example.com", role)
		if rec := a.get("/api/watermark", ck); rec.Code != http.StatusForbidden {
			t.Errorf("%s: GET = %d", role, rec.Code)
		}
		if rec := a.post("/api/watermark", watermarkBody(ok), ck); rec.Code != http.StatusForbidden {
			t.Errorf("%s: POST = %d", role, rec.Code)
		}
	}
	if rec := a.get("/api/watermark", nil); rec.Code != http.StatusUnauthorized {
		t.Errorf("signed out = %d", rec.Code)
	}
	if rec := a.post("/api/watermark", watermarkBody(ok), nil); rec.Code != http.StatusUnauthorized {
		t.Errorf("signed out save = %d", rec.Code)
	}
	if got := a.configWatermark(); got != logoOnly {
		t.Errorf("refused saves changed it: %+v", got)
	}
}
