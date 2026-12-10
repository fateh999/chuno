package chuno

import (
	"bytes"
	"io/fs"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/fateh999/chuno/internal/config"
	"github.com/fateh999/chuno/internal/db"
	"github.com/fateh999/chuno/internal/db/dbgen"
	"github.com/fateh999/chuno/internal/version"
	"github.com/fateh999/chuno/web"
)

// clientConfig is what GET /api/config returns. The frontend reads it at
// start-up and hides every feature that is switched off.
type clientConfig struct {
	Version    string         `json:"version"`
	Branding   clientBranding `json:"branding"`
	Features   clientFeatures `json:"features"`
	SiteNotice string         `json:"siteNotice"`
}

// clientBranding holds the studio name from setup. The colour and logo are
// placeholders until studio branding is stored (#15).
type clientBranding struct {
	StudioName   string `json:"studioName"`
	PrimaryColor string `json:"primaryColor"`
	LogoURL      string `json:"logoUrl"`
}

type clientFeatures struct {
	StorageSettingsEditable bool `json:"storageSettingsEditable"`
	UpdateCheck             bool `json:"updateCheck"`
	Backups                 bool `json:"backups"`
	SetupCode               bool `json:"setupCode"`
}

// defaultPrimaryColor is the design's theme colour.
const defaultPrimaryColor = "#9C2B5C"

func apiConfig(cfg *config.Config, database *db.DB) http.HandlerFunc {
	body := clientConfig{
		Version:  version.Version,
		Branding: clientBranding{StudioName: "Chuno", PrimaryColor: defaultPrimaryColor},
		Features: clientFeatures{
			StorageSettingsEditable: cfg.StorageSettingsEditable,
			UpdateCheck:             cfg.UpdateCheck,
			Backups:                 cfg.BackupsEnabled,
			SetupCode:               cfg.SetupCodeEnabled,
		},
		SiteNotice: cfg.SiteNotice,
	}
	return func(w http.ResponseWriter, r *http.Request) {
		resp := body
		if database != nil {
			// The studio name from setup. Before setup, or if the database is
			// down, the default name keeps the app usable.
			_ = database.Tx(r, func(q *dbgen.Queries) error {
				s, err := q.GetStudioSettings(r.Context())
				if err == nil && s.Name != "" {
					resp.Branding.StudioName = s.Name
				}
				return err
			})
		}
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, http.StatusOK, resp)
	}
}

// webApp is the frontend the router serves. Tests swap it.
var webApp = web.App()

const notBuiltPage = `<!doctype html><meta charset="utf-8"><title>Chuno</title>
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
