package chuno

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/config"
	"github.com/fateh999/chuno/internal/db"
	"github.com/fateh999/chuno/internal/jobs"
	"github.com/fateh999/chuno/internal/version"
)

// queue gets the handlers for jobs the routes enqueue; nil in tests that
// run no jobs.
func newRouter(cfg *config.Config, opts Options, database *db.DB, queue *jobs.Queue, logger *slog.Logger, setup *auth.SetupCode) http.Handler {
	r := chi.NewRouter()
	r.Use(middleware.RequestID)
	r.Use(clientIP(cfg.TrustedProxy))
	r.Use(requestLogger(logger))
	r.Use(middleware.Recoverer)
	r.Use(csrfProtect(cfg.BaseURL.String()))
	for _, m := range opts.Middleware {
		r.Use(m)
	}

	r.Get("/healthz", healthz(database))
	a := newAuthAPI(cfg, database, setup, logger)
	s := newStorageAPI(a, opts.withDefaults(cfg).Limits)
	br := &brandingAPI{s}
	r.Get("/api/config", br.config)
	r.Get("/api/session", a.session)
	r.Post("/api/setup", a.createOwner)
	r.Post("/api/login", a.login)
	r.Post("/api/logout", a.logout)
	r.Post("/api/recover/request", a.requestRecovery)
	r.Post("/api/recover/check", a.checkRecovery)
	r.Post("/api/recover", a.recoverOwner)
	r.Get("/api/account/devices", a.devices)
	r.Post("/api/account/devices/logout-others", a.logoutOtherDevices)
	r.Post("/api/account/devices/{id}/logout", a.logoutDevice)
	r.Post("/api/account/profile", a.updateProfile)
	r.Post("/api/account/password", a.changePassword)
	a.notificationRoutes(r)
	a.teamRoutes(r)
	a.resetRoutes(r)
	s.routes(r)
	galleries := &galleriesAPI{storageAPI: s, queue: queue}
	galleries.mail = newMail(cfg)
	if queue != nil {
		galleries.jobs(queue)
		galleries.cleanupJobs(queue)
		galleries.emailJobs(queue)
	}
	if cfg.BackupsEnabled {
		backups := newBackupsAPI(s, queue)
		if queue != nil {
			backups.jobs(queue)
		}
		backups.routes(r)
		backups.setupRoutes(r)
	}
	galleries.routes(r)
	galleries.uploadRoutes(r)
	galleries.pageRoutes(r)
	galleries.settingsRoutes(r)
	newClientAPI(galleries).routes(r)
	br.routes(r)
	br.watermarkRoutes(r)
	up := newUpdatesAPI(a)
	if queue != nil {
		up.jobs(queue)
	}
	up.routes(r)

	app := spa(webApp)
	// Invite, reset and client links carry their token in the page path: keep
	// it out of Referer headers. (requestLogger keeps it out of the logs.)
	noReferrer := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Referrer-Policy", "no-referrer")
		app(w, r)
	}
	r.Get("/join/*", noReferrer)
	r.Get("/reset/*", noReferrer)
	r.Get(clientLinkPath+"*", noReferrer)
	r.NotFound(app)

	if opts.ExtraRoutes != nil {
		opts.ExtraRoutes(r)
	}
	return r
}

// clientIP records the visitor's IP; read it with middleware.GetClientIP.
// Behind a proxy (TRUSTED_PROXY=true) it is the X-Forwarded-For entry added by
// that one proxy hop, so a visitor can't fake it. Otherwise it is the TCP peer
// and forwarded headers are ignored.
func clientIP(trustedProxy bool) func(http.Handler) http.Handler {
	if trustedProxy {
		return middleware.ClientIPFromXFFTrustedProxies(1)
	}
	return middleware.ClientIPFromRemoteAddr
}

// healthz reports whether the app and its database are up. It answers 503
// when the database is down.
func healthz(database *db.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		status, dbState := http.StatusOK, "ok"
		if err := database.Ping(ctx); err != nil {
			status, dbState = http.StatusServiceUnavailable, "down"
		}
		writeJSON(w, status, map[string]any{"ok": status == http.StatusOK, "version": version.Version, "db": dbState})
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// requestLogger logs one line per request. Health checks log at debug level
// so platform probes don't fill the logs.
func requestLogger(logger *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			ww := middleware.NewWrapResponseWriter(w, r.ProtoMajor)
			next.ServeHTTP(ww, r)

			level := slog.LevelInfo
			if r.URL.Path == "/healthz" {
				level = slog.LevelDebug
			}
			logger.LogAttrs(r.Context(), level, "request",
				slog.String("method", r.Method),
				slog.String("path", logPath(r.URL.Path)),
				slog.Int("status", ww.Status()),
				slog.Int("bytes", ww.BytesWritten()),
				slog.Duration("duration", time.Since(start)),
				slog.String("ip", middleware.GetClientIP(r.Context())),
				slog.String("request_id", middleware.GetReqID(r.Context())),
			)
		})
	}
}

// tokenPaths are paths whose next part is a secret link token.
var tokenPaths = []string{"/join/", "/reset/", clientLinkPath, clientAPIPath}

// logPath hides the token in an invite, reset or client link's path.
func logPath(p string) string {
	for _, prefix := range tokenPaths {
		if strings.HasPrefix(p, prefix) {
			return prefix + "***"
		}
	}
	return p
}
