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
	"strings"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/config"
	"github.com/fateh999/chuno/internal/db"
	"github.com/fateh999/chuno/internal/jobs"
	"github.com/fateh999/chuno/internal/version"
)

// Options are the start-up hooks. Leave them empty for normal use.
type Options struct {
	// StudioResolver picks the Postgres schema a request uses.
	// Default: DB_SCHEMA.
	StudioResolver StudioResolver

	// Limits returns the limits for a request.
	// Default: MAX_ACTIVE_GALLERIES, MAX_STORAGE_GB and MAX_LINK_EXPIRY_DAYS.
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
	// MaxLinkExpiryDays is the most days ahead a client link can be set to
	// close. Never more than 365.
	MaxLinkExpiryDays int
}

// withDefaults fills every empty hook with its default.
func (o Options) withDefaults(cfg *config.Config) Options {
	if o.StudioResolver == nil {
		schema := cfg.DBSchema
		o.StudioResolver = func(*http.Request) (string, error) { return schema, nil }
	}
	if o.Limits == nil {
		l := Limits{MaxActiveGalleries: cfg.MaxActiveGalleries, MaxStorageGB: cfg.MaxStorageGB, MaxLinkExpiryDays: cfg.MaxLinkExpiryDays}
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
  migrate   Update the database (migrate status: list migrations)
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
		return migrate(ctx, args[1:], cfg, stdout, stderr, logger)
	}

	pool, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		_, _ = fmt.Fprintln(stderr, oneLine(err))
		return 1
	}
	defer pool.Close()
	// Update the database before taking requests.
	if err := db.Migrate(ctx, cfg.DatabaseURL, cfg.DBSchema, logger); err != nil {
		_, _ = fmt.Fprintln(stderr, oneLine(err))
		return 1
	}

	setup, err := startSetup(ctx, cfg, pool, logger)
	if err != nil {
		_, _ = fmt.Fprintln(stderr, oneLine(err))
		return 1
	}

	opts = opts.withDefaults(cfg)
	database := db.New(pool, db.Resolver(opts.StudioResolver))
	// Background jobs run in DB_SCHEMA, the schema migrations keep up to date.
	queue := jobs.New(pool, []string{cfg.DBSchema}, logger)
	if err := serve(ctx, cfg, opts, database, queue, logger, setup); err != nil {
		logger.Error("server stopped", "err", err)
		return 1
	}
	return 0
}

// migrate runs `chuno migrate` (apply pending) or `chuno migrate status`
// on DB_SCHEMA.
func migrate(ctx context.Context, args []string, cfg *config.Config, stdout, stderr io.Writer, logger *slog.Logger) int {
	sub := "up"
	if len(args) > 0 {
		sub = args[0]
	}
	var err error
	switch sub {
	case "up":
		err = db.Migrate(ctx, cfg.DatabaseURL, cfg.DBSchema, logger)
	case "status":
		err = db.Status(ctx, cfg.DatabaseURL, cfg.DBSchema, stdout)
	default:
		_, _ = fmt.Fprintf(stderr, "unknown migrate command %q (use: migrate, migrate status)\n", sub)
		return 2
	}
	if err != nil {
		_, _ = fmt.Fprintln(stderr, oneLine(err))
		return 1
	}
	return 0
}

// oneLine joins a multi-line error (pgx lists every address it tried) into
// one line, so start-up failures stay one line.
func oneLine(err error) string { return strings.Join(strings.Fields(err.Error()), " ") }

func serve(ctx context.Context, cfg *config.Config, opts Options, database *db.DB, queue *jobs.Queue, logger *slog.Logger, setup *auth.SetupCode) error {
	ln, err := net.Listen("tcp", listenAddr) //nolint:gosec // G102: must be reachable from outside the container
	if err != nil {
		return err
	}
	srv := &http.Server{
		Handler:           newRouter(cfg, opts, database, queue, logger, setup),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
		ErrorLog:          slog.NewLogLogger(logger.Handler(), slog.LevelWarn),
	}

	errc := make(chan error, 1)
	go func() { errc <- srv.Serve(ln) }()
	jobsCtx, stopJobs := context.WithCancel(ctx)
	defer stopJobs()
	jobsDone := make(chan error, 1)
	go func() { jobsDone <- queue.Run(jobsCtx) }()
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
	// A job cut short here is retried after the next start.
	stopJobs()
	if err := <-jobsDone; err != nil {
		logger.Error("background jobs stopped", "err", err)
	}
	logger.Info("stopped")
	return nil
}
