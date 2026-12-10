// Package chuno is the whole Chuno app behind one entry point, Run.
//
// Normal installs call chuno.Run(chuno.Options{}). The hooks in Options are
// optional and every feature works with none of them set.
package chuno

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/fateh999/chuno/internal/config"
	"github.com/fateh999/chuno/internal/version"
)

// Options are the start-up hooks. Leave them empty for normal use.
type Options struct {
	// StudioResolver picks the Postgres schema a request uses.
	// Default: DB_SCHEMA.
	StudioResolver StudioResolver

	// Limits returns the limits for a request.
	// Default: MAX_ACTIVE_GALLERIES and MAX_STORAGE_GB.
	Limits LimitsFunc

	// ExtraRoutes adds more HTTP routes. Default: none.
	ExtraRoutes func(r chi.Router)

	// Middleware wraps every request, in order, for example to block some
	// actions. Default: none.
	Middleware []func(http.Handler) http.Handler
}

// StudioResolver returns the Postgres schema for a request.
type StudioResolver func(r *http.Request) (schema string, err error)

// LimitsFunc returns the limits that apply to a request.
type LimitsFunc func(r *http.Request) (Limits, error)

// Limits on what a studio can do. A zero value means no limit.
type Limits struct {
	MaxActiveGalleries int
	MaxStorageGB       int
}

// withDefaults fills every empty hook with its default.
func (o Options) withDefaults(cfg *config.Config) Options {
	if o.StudioResolver == nil {
		schema := cfg.DBSchema
		o.StudioResolver = func(*http.Request) (string, error) { return schema, nil }
	}
	if o.Limits == nil {
		l := Limits{MaxActiveGalleries: cfg.MaxActiveGalleries, MaxStorageGB: cfg.MaxStorageGB}
		o.Limits = func(*http.Request) (Limits, error) { return l, nil }
	}
	return o
}

// Run reads the command from the command line, runs it and exits the
// process. Commands: serve (default), migrate, version.
func Run(opts Options) {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	code := run(ctx, os.Args[1:], os.Getenv, os.Stdout, os.Stderr, opts)
	stop()
	os.Exit(code)
}

// listenAddr is where serve listens. Tests change it.
var listenAddr = ":8080"

const shutdownTimeout = 15 * time.Second

const usage = `Usage: chuno [command]

Commands:
  serve     Run the web app (default)
  migrate   Update the database
  version   Print the version

Settings come from environment variables. See .env.example.
`

func run(ctx context.Context, args []string, getenv func(string) string, stdout, stderr io.Writer, opts Options) int {
	cmd := "serve"
	if len(args) > 0 {
		cmd = args[0]
	}

	switch cmd {
	case "version":
		_, _ = fmt.Fprintln(stdout, version.Version)
		return 0
	case "help", "-h", "--help":
		_, _ = fmt.Fprint(stdout, usage)
		return 0
	case "serve", "migrate":
	default:
		_, _ = fmt.Fprintf(stderr, "unknown command %q\n\n%s", cmd, usage)
		return 2
	}

	cfg, err := config.Load(getenv)
	if err != nil {
		_, _ = fmt.Fprintln(stderr, err)
		return 1
	}
	logger := slog.New(slog.NewJSONHandler(stderr, nil))

	if cmd == "migrate" {
		// The database arrives in #2.
		logger.Info("no migrations yet")
		return 0
	}

	if err := serve(ctx, cfg, opts.withDefaults(cfg), logger); err != nil {
		logger.Error("server stopped", "err", err)
		return 1
	}
	return 0
}

func serve(ctx context.Context, cfg *config.Config, opts Options, logger *slog.Logger) error {
	ln, err := net.Listen("tcp", listenAddr) //nolint:gosec // G102: must be reachable from outside the container
	if err != nil {
		return err
	}
	srv := &http.Server{
		Handler:           newRouter(cfg, opts, logger),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
		ErrorLog:          slog.NewLogLogger(logger.Handler(), slog.LevelWarn),
	}

	errc := make(chan error, 1)
	go func() { errc <- srv.Serve(ln) }()
	logger.Info("chuno started", "version", version.Version, "addr", ln.Addr().String(), "base_url", cfg.BaseURL.String())

	select {
	case err := <-errc:
		return err
	case <-ctx.Done():
	}

	logger.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		return err
	}
	if err := <-errc; !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	logger.Info("stopped")
	return nil
}
