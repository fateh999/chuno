package db

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/fateh999/chuno/internal/db/dbgen"
	"github.com/fateh999/chuno/migrations"
)

var quietLogger = slog.New(slog.NewTextHandler(io.Discard, nil))

func TestSetSearchPathQuotes(t *testing.T) {
	tests := map[string]string{
		"public":               `SET LOCAL search_path TO "public"`,
		"Studio A":             `SET LOCAL search_path TO "Studio A"`,
		`x"; DROP TABLE users`: `SET LOCAL search_path TO "x""; DROP TABLE users"`,
	}
	for schema, want := range tests {
		if got := setSearchPath(schema); got != want {
			t.Errorf("setSearchPath(%q) = %s, want %s", schema, got, want)
		}
	}
}

func TestEmptySchemaRefused(t *testing.T) {
	if err := InSchema(context.Background(), nil, "", nil); err == nil {
		t.Error("InSchema with no schema: want error")
	}
	if err := Migrate(context.Background(), "postgres://x", "", quietLogger); err == nil {
		t.Error("Migrate with no schema: want error")
	}
}

func TestPingWithoutPool(t *testing.T) {
	var d *DB
	if err := d.Ping(context.Background()); err == nil {
		t.Error("want error")
	}
}

// commentLine matches SQL line comments, which may mention schemas.
var commentLine = regexp.MustCompile(`--.*`)

// TestNoSchemaNames keeps schema names out of SQL: the schema always comes
// from search_path.
func TestNoSchemaNames(t *testing.T) {
	banned := regexp.MustCompile(`(?i)\bschema\b|search_path|\bpublic\s*\.|\b[a-z_][a-z0-9_]*\s*\.\s*(studio_settings|users|sessions|recovery_codes|invites|storage_configs|galleries|gallery_functions|photos|goose_db_version)\b`)
	for _, dir := range []string{"../../migrations", "../../queries"} {
		files, err := filepath.Glob(filepath.Join(dir, "*.sql"))
		if err != nil || len(files) == 0 {
			t.Fatalf("no SQL in %s: %v", dir, err)
		}
		for _, f := range files {
			b, err := os.ReadFile(f) //nolint:gosec // test reads repo files
			if err != nil {
				t.Fatal(err)
			}
			code := commentLine.ReplaceAllString(string(b), "")
			if m := banned.FindString(code); m != "" {
				t.Errorf("%s names a schema: %q", f, m)
			}
		}
	}
}

func TestMigrationsEmbedded(t *testing.T) {
	files, err := fs.Glob(migrations.FS, "*.sql")
	if err != nil || len(files) == 0 {
		t.Fatalf("no embedded migrations: %v", err)
	}
}

// testDatabaseURL returns TEST_DATABASE_URL, or skips the test without it.
func testDatabaseURL(t *testing.T) string {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping Postgres test")
	}
	return url
}

// newSchema returns a unique schema name and drops it after the test.
func newSchema(t *testing.T, pool *pgxpool.Pool, prefix string) string {
	t.Helper()
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	name := prefix + hex.EncodeToString(b)
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), "DROP SCHEMA IF EXISTS "+quote(name)+" CASCADE")
	})
	return name
}

func TestMigrationsInTwoSchemas(t *testing.T) {
	url := testDatabaseURL(t)
	ctx := context.Background()

	// One connection, so both schemas share it and must not leak into each
	// other.
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		t.Fatal(err)
	}
	cfg.MaxConns = 1
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)

	var before string
	if err := pool.QueryRow(ctx, "SHOW search_path").Scan(&before); err != nil {
		t.Fatal(err)
	}

	// The second name needs quoting: capitals, a space and a quote.
	a := newSchema(t, pool, "studio_a_")
	b := newSchema(t, pool, `Studio "B" `)

	for _, s := range []string{a, b} {
		if err := Migrate(ctx, url, s, quietLogger); err != nil {
			t.Fatalf("first migrate %q: %v", s, err)
		}
		// Running again on an up-to-date schema is a no-op.
		if err := Migrate(ctx, url, s, quietLogger); err != nil {
			t.Fatalf("second migrate %q: %v", s, err)
		}
		var out bytes.Buffer
		if err := Status(ctx, url, s, &out); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(out.String(), "00001_init.sql") || !strings.Contains(out.String(), "applied") {
			t.Errorf("status for %q:\n%s", s, out.String())
		}
	}

	// Each schema has its own tables and its own goose history.
	for _, s := range []string{a, b} {
		var n int
		// Later migrations add tables, so count only the first ones.
		err := pool.QueryRow(ctx, "SELECT count(*) FROM pg_tables WHERE schemaname = $1 AND tablename = ANY($2)",
			s, []string{"studio_settings", "users", "sessions", "goose_db_version"}).Scan(&n)
		if err != nil || n != 4 {
			t.Errorf("schema %q has %d tables, want 4 (err %v)", s, n, err)
		}
	}

	// A user made in A is not seen in B, and B can reuse the email.
	err = InSchema(ctx, pool, a, func(q *dbgen.Queries) error {
		_, err := q.CreateUser(ctx, dbgen.CreateUserParams{Name: "Asha", Email: "Asha@example.com", PasswordHash: "x", Role: "owner"})
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	counts := map[string]int64{}
	for _, s := range []string{a, b} {
		err := InSchema(ctx, pool, s, func(q *dbgen.Queries) error {
			n, err := q.CountUsers(ctx)
			counts[s] = n
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	if counts[a] != 1 || counts[b] != 0 {
		t.Errorf("user counts = %v, want A=1 B=0", counts)
	}
	err = InSchema(ctx, pool, b, func(q *dbgen.Queries) error {
		_, err := q.CreateUser(ctx, dbgen.CreateUserParams{Name: "Ben", Email: "asha@example.com", PasswordHash: "x", Role: "owner"})
		return err
	})
	if err != nil {
		t.Errorf("same email in another studio: %v", err)
	}

	// Email is unique per studio, ignoring case.
	err = InSchema(ctx, pool, a, func(q *dbgen.Queries) error {
		_, err := q.CreateUser(ctx, dbgen.CreateUserParams{Name: "Dup", Email: "ASHA@example.com", PasswordHash: "x", Role: "editor"})
		return err
	})
	if err == nil {
		t.Error("duplicate email in one studio: want error")
	}
	err = InSchema(ctx, pool, a, func(q *dbgen.Queries) error {
		u, err := q.GetUserByEmail(ctx, "asha@EXAMPLE.com")
		if err == nil && u.Name != "Asha" {
			t.Errorf("GetUserByEmail = %+v", u)
		}
		return err
	})
	if err != nil {
		t.Error(err)
	}

	// studio_settings has exactly one row and refuses a second.
	err = InSchema(ctx, pool, a, func(q *dbgen.Queries) error {
		if _, err := q.GetStudioSettings(ctx); err != nil {
			return err
		}
		return errors.New("rollback")
	})
	if err == nil || err.Error() != "rollback" {
		t.Errorf("GetStudioSettings: %v", err)
	}
	if _, err := pool.Exec(ctx, "INSERT INTO "+quote(a)+".studio_settings DEFAULT VALUES"); err == nil {
		t.Error("second studio_settings row: want error")
	}

	// SET LOCAL ended with each transaction.
	var after string
	if err := pool.QueryRow(ctx, "SHOW search_path").Scan(&after); err != nil {
		t.Fatal(err)
	}
	if after != before {
		t.Errorf("search_path leaked: %q, want %q", after, before)
	}

	// Tx picks the schema with the resolver.
	d := New(pool, func(r *http.Request) (string, error) { return r.Header.Get("X-Studio"), nil })
	for s, want := range map[string]int64{a: 1, b: 1} {
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		req.Header.Set("X-Studio", s)
		err := d.Tx(req, func(q *dbgen.Queries) error {
			n, err := q.CountUsers(ctx)
			if n != want {
				t.Errorf("Tx in %q: %d users, want %d", s, n, want)
			}
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := d.Ping(ctx); err != nil {
		t.Errorf("Ping: %v", err)
	}
}
