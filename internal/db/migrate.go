package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log/slog"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/pressly/goose/v3/lock"

	"github.com/fateh999/chuno/migrations"
)

// Migrate applies every pending migration to schema, creating the schema if
// it is missing. A Postgres advisory lock lets only one app run migrations
// at a time, so several copies can start together during an update.
func Migrate(ctx context.Context, databaseURL, schema string, logger *slog.Logger) error {
	return withProvider(ctx, databaseURL, schema, func(p *goose.Provider) error {
		results, err := p.Up(ctx)
		for _, r := range results {
			if r.Error == nil {
				logger.Info("migration applied", "schema", schema, "version", r.Source.Version, "duration", r.Duration)
			}
		}
		if err != nil {
			return fmt.Errorf("migrate %s: %w", schema, err)
		}
		if len(results) == 0 {
			logger.Info("database is up to date", "schema", schema)
		}
		return nil
	})
}

// Status writes one line per migration: its version, file and state.
func Status(ctx context.Context, databaseURL, schema string, w io.Writer) error {
	return withProvider(ctx, databaseURL, schema, func(p *goose.Provider) error {
		statuses, err := p.Status(ctx)
		if err != nil {
			return err
		}
		_, _ = fmt.Fprintf(w, "Schema: %s\n", schema)
		for _, s := range statuses {
			applied := ""
			if s.State == goose.StateApplied {
				applied = s.AppliedAt.Format("2006-01-02 15:04:05")
			}
			_, _ = fmt.Fprintf(w, "%5d  %-30s %-8s %s\n", s.Source.Version, s.Source.Path, s.State, applied)
		}
		return nil
	})
}

// withProvider opens a goose provider on a connection whose search_path is
// schema only, so migrations and goose's own version table land there.
func withProvider(ctx context.Context, databaseURL, schema string, fn func(*goose.Provider) error) error {
	if schema == "" {
		return errors.New("no schema")
	}
	cfg, err := pgx.ParseConfig(databaseURL)
	if err != nil {
		return fmt.Errorf("DATABASE_URL: %w", err)
	}
	cfg.RuntimeParams["search_path"] = quote(schema)
	sqlDB := stdlib.OpenDB(*cfg)
	defer func() { _ = sqlDB.Close() }()

	if err := ensureSchema(ctx, sqlDB, schema); err != nil {
		return err
	}
	locker, err := lock.NewPostgresSessionLocker()
	if err != nil {
		return err
	}
	p, err := goose.NewProvider(goose.DialectPostgres, sqlDB, migrations.FS, goose.WithSessionLocker(locker))
	if err != nil {
		return err
	}
	return fn(p)
}

// ensureSchema creates schema if it is missing. It checks first, so a
// database user without CREATE rights can still use a schema made for it.
func ensureSchema(ctx context.Context, sqlDB *sql.DB, schema string) error {
	var exists bool
	err := sqlDB.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = $1)", schema).Scan(&exists)
	if err != nil {
		return fmt.Errorf("can't reach the database: %w", err)
	}
	if exists {
		return nil
	}
	_, err = sqlDB.ExecContext(ctx, "CREATE SCHEMA "+quote(schema))
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "42P06" { // duplicate_schema: another copy made it first
		return nil
	}
	if err != nil {
		return fmt.Errorf("create schema %s: %w", schema, err)
	}
	return nil
}
