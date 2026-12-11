// Package db connects to Postgres, runs migrations and runs queries in the
// right studio's schema.
//
// One studio = one schema. SQL never names a schema: every query runs in a
// transaction that first sets search_path to the studio's schema.
package db

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/fateh999/chuno/internal/db/dbgen"
)

// connectTimeout limits how long start-up waits for Postgres.
const connectTimeout = 10 * time.Second

// Open creates a connection pool and checks that Postgres answers.
func Open(ctx context.Context, databaseURL string) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		return nil, fmt.Errorf("DATABASE_URL: %w", err)
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, err
	}
	pingCtx, cancel := context.WithTimeout(ctx, connectTimeout)
	defer cancel()
	if err := pool.Ping(pingCtx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("can't reach the database: %w", err)
	}
	return pool, nil
}

// Resolver returns the schema for a request. See chuno.StudioResolver.
type Resolver func(r *http.Request) (schema string, err error)

// DB runs queries for requests, each in its studio's schema.
type DB struct {
	pool    *pgxpool.Pool
	resolve Resolver
}

// New returns a DB that picks each request's schema with resolve.
func New(pool *pgxpool.Pool, resolve Resolver) *DB {
	return &DB{pool: pool, resolve: resolve}
}

// Ping checks that the database answers.
func (d *DB) Ping(ctx context.Context) error {
	if d == nil || d.pool == nil {
		return errors.New("no database")
	}
	return d.pool.Ping(ctx)
}

// Tx runs fn in one transaction in the request's studio schema. It commits
// if fn returns nil and rolls back otherwise.
func (d *DB) Tx(r *http.Request, fn func(q *dbgen.Queries) error) error {
	schema, err := d.SchemaOf(r)
	if err != nil {
		return err
	}
	return InSchema(r.Context(), d.pool, schema, fn)
}

// SchemaOf returns the studio schema a request uses.
func (d *DB) SchemaOf(r *http.Request) (string, error) {
	schema, err := d.resolve(r)
	if err != nil {
		return "", fmt.Errorf("pick studio: %w", err)
	}
	return schema, nil
}

// Write runs fn in one read-write transaction in schema, for work that
// needs SQL sqlc can't write, such as restoring a backup. It commits if fn
// returns nil and rolls back otherwise.
func (d *DB) Write(ctx context.Context, schema string, fn func(tx pgx.Tx) error) error {
	if schema == "" {
		return errors.New("no schema")
	}
	return pgx.BeginFunc(ctx, d.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, setSearchPath(schema)); err != nil {
			return err
		}
		return fn(tx)
	})
}

// InSchema runs fn in one transaction in schema, for work outside a
// request such as background jobs.
func (d *DB) InSchema(ctx context.Context, schema string, fn func(q *dbgen.Queries) error) error {
	return InSchema(ctx, d.pool, schema, fn)
}

// Snapshot runs fn in a read-only transaction in schema that sees every
// table as of one moment, for exports such as backups.
func (d *DB) Snapshot(ctx context.Context, schema string, fn func(tx pgx.Tx) error) error {
	if schema == "" {
		return errors.New("no schema")
	}
	opts := pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}
	return pgx.BeginTxFunc(ctx, d.pool, opts, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, setSearchPath(schema)); err != nil {
			return err
		}
		return fn(tx)
	})
}

// InSchema runs fn in one transaction with search_path set to schema only.
// SET LOCAL ends with the transaction, so the pooled connection goes back
// clean.
func InSchema(ctx context.Context, pool *pgxpool.Pool, schema string, fn func(q *dbgen.Queries) error) error {
	if schema == "" {
		return errors.New("no schema")
	}
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, setSearchPath(schema)); err != nil {
			return err
		}
		return fn(dbgen.New(tx))
	})
}

// setSearchPath returns the statement that switches to schema. The name is
// quoted, so any string is safe.
func setSearchPath(schema string) string {
	return "SET LOCAL search_path TO " + quote(schema)
}

func quote(schema string) string { return pgx.Identifier{schema}.Sanitize() }
