package chuno

import (
	"bytes"
	"io/fs"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/fateh999/chuno/internal/branding"
	"github.com/fateh999/chuno/internal/db/dbgen"
	"github.com/fateh999/chuno/internal/version"
	"github.com/fateh999/chuno/web"
)

// clientConfig is what GET /api/config returns. The frontend reads it at
// start-up and hides every feature that is switched off.
type clientConfig struct {
	Version  string         `json:"version"`
	Branding clientBranding `json:"branding"`
	// Watermark is drawn over client photos of galleries that have it on.
	Watermark  watermarkSettings `json:"watermark"`
	Features   clientFeatures    `json:"features"`
	SiteNotice string            `json:"siteNotice"`
}

// clientBranding is the studio's branding from the Branding page. It is
// public: every client link shows it. The logo is a signed link that stays
// the same for hours, so browsers cache it.
type clientBranding struct {
	StudioName   string `json:"studioName"`
	PrimaryColor string `json:"primaryColor"`
	LogoURL      string `json:"logoUrl"`
	// WhatsApp is the number for "Message studio" buttons, "" for none.
	WhatsApp     string `json:"whatsapp"`
	ShowMadeWith bool   `json:"showMadeWith"`
	// DashboardTheme: the photographer's dashboard uses the colour and logo
	// too. Client links always do.
	DashboardTheme bool `json:"dashboardTheme"`
}

type clientFeatures struct {
	StorageSettingsEditable bool `json:"storageSettingsEditable"`
	UpdateCheck             bool `json:"updateCheck"`
	Backups                 bool `json:"backups"`
	SetupCode               bool `json:"setupCode"`
	// InstallStorage: the S3_* variables set the storage, so restoring at
	// setup needs no bucket details.
	InstallStorage bool `json:"installStorage"`
	// Email: notifications can be emailed.
	Email bool `json:"email"`
}

// GET /api/config: one small query, plus signing the logo link.
func (b *brandingAPI) config(w http.ResponseWriter, r *http.Request) {
	resp := clientConfig{
		Version: version.Version,
		Branding: clientBranding{
			StudioName: "Chuno Photos", PrimaryColor: branding.DefaultColor, ShowMadeWith: true, DashboardTheme: true,
		},
		Features: clientFeatures{
			StorageSettingsEditable: b.cfg.StorageSettingsEditable,
			UpdateCheck:             b.cfg.UpdateCheck,
			Backups:                 b.cfg.BackupsEnabled,
			SetupCode:               b.cfg.SetupCodeEnabled,
			InstallStorage:          b.cfg.S3.Configured(),
			Email:                   b.cfg.Email.On(),
		},
		SiteNotice: b.cfg.SiteNotice,
		Watermark:  defaultWatermark("Chuno Photos"),
	}
	if b.db != nil {
		// Before setup, or if the database is down, the defaults keep the
		// app usable.
		_ = b.db.Tx(r, func(q *dbgen.Queries) error {
			// Email set on Settings → Email turns it on too.
			if on, err := b.emailOn(r.Context(), q); err == nil {
				resp.Features.Email = on
			}
			s, err := q.GetStudioSettings(r.Context())
			if err != nil {
				return err
			}
			if s.Name != "" {
				resp.Branding.StudioName = s.Name
			}
			resp.Branding.PrimaryColor = s.PrimaryColor
			resp.Branding.LogoURL = b.logoURL(r, q, &s)
			resp.Branding.WhatsApp = s.Whatsapp
			resp.Branding.ShowMadeWith = s.ShowMadeWith
			resp.Branding.DashboardTheme = s.DashboardTheme
			resp.Watermark = watermarkOf(&s)
			if resp.Watermark.Text == "" {
				resp.Watermark.Text = strings.ToUpper(resp.Branding.StudioName)
			}
			return nil
		})
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, resp)
}

// webApp is the frontend the router serves. Tests swap it.
var webApp = web.App()

const notBuiltPage = `<!doctype html><meta charset="utf-8"><title>Chuno Photos</title>
<p>The web app isn't built into this binary. Run <code>make build</code>.</p>`

// spa serves the built React app. Paths that aren't files get index.html so
// the app's own routes work on reload. Unknown /api/ paths stay 404.
func spa(app fs.FS) http.HandlerFunc {
	built := web.Built(app)
	var index []byte
	if built {
		index, _ = fs.ReadFile(app, "index.html")
	}
	return func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api" || strings.HasPrefix(r.URL.Path, "/api/") {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
			return
		}
		if !built {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(notBuiltPage))
			return
		}

		name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if name != "" && name != "index.html" {
			if f, err := app.Open(name); err == nil {
				st, err := f.Stat()
				_ = f.Close()
				if err == nil && !st.IsDir() {
					if strings.HasPrefix(name, "assets/") {
						// Vite puts a content hash in every asset name.
						w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
					}
					http.ServeFileFS(w, r, app, name) //nolint:gosec // G703: name is path.Clean-ed from "/" and fs.FS rejects ".."
					return
				}
			}
		}
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeContent(w, r, "index.html", time.Time{}, bytes.NewReader(index))
	}
}
