package backup

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/fateh999/chuno/internal/db"
)

func TestKeys(t *testing.T) {
	at := time.Date(2026, 12, 11, 2, 0, 0, 123e6, time.FixedZone("IST", 5*3600+1800))
	k := Key(at)
	if got, ok := TimeOf(k); !ok || !got.Equal(at) {
		t.Errorf("TimeOf(%q) = %v, %v", k, got, ok)
	}
	if _, ok := TimeOf("backups/notes.txt"); ok {
		t.Error("TimeOf of another file")
	}
	if k != "backups/chuno-backup-20261210T203000.123Z.json.gz" || !IsKey(k) || FileName(k) != "chuno-backup-20261210T203000.123Z.json.gz" {
		t.Errorf("Key = %q", k)
	}
	for _, other := range []string{"backups/notes.txt", "backups/chuno-backup-x.json.gz", "galleries/chuno-backup-20261210T203000.123Z.json.gz", "backups/old/" + FileName(k)} {
		if IsKey(other) {
			t.Errorf("IsKey(%q) = true", other)
		}
	}
}

func TestRetention(t *testing.T) {
	start := time.Date(2026, 12, 1, 2, 0, 0, 0, time.UTC)
	var keys []string
	for i := range 15 {
		keys = append(keys, Key(start.AddDate(0, 0, i)))
	}
	// Listed in any order, with someone else's file in the folder.
	shuffled := append([]string{"backups/keep-me.txt"}, keys...)
	slices.Reverse(shuffled)

	if got := Expired(shuffled, Keep); !slices.Equal(got, keys[:1]) {
		t.Errorf("15 backups: delete %v, want the oldest %v", got, keys[:1])
	}
	if got := Expired(shuffled[:14], Keep); got != nil {
		t.Errorf("14 backups: delete %v, want none", got)
	}
	if got := Expired(append(keys, Key(start.AddDate(0, 0, 20))), Keep); !slices.Equal(got, keys[:2]) {
		t.Errorf("16 backups: delete %v", got)
	}
	if got := Latest(shuffled); got != keys[14] {
		t.Errorf("Latest = %q, want %q", got, keys[14])
	}
	if got := Latest([]string{"backups/keep-me.txt"}); got != "" {
		t.Errorf("Latest with no backups = %q", got)
	}
}

func TestOrder(t *testing.T) {
	tables := func(names ...string) []Table {
		var out []Table
		for _, n := range names {
			out = append(out, Table{Name: n})
		}
		return out
	}
	names := func(ts []Table) string {
		var out []string
		for _, t := range ts {
			out = append(out, t.Name)
		}
		return strings.Join(out, " ")
	}
	refs := map[string][]string{
		"sessions":  {"users"},
		"galleries": {"users", "storage_configs"},
		"photos":    {"galleries", "users"},
		"jobs":      {"jobs"}, // references itself: no wait
	}
	got := names(order(tables("users", "photos", "jobs", "galleries", "storage_configs", "sessions", "studio_settings"), refs))
	if want := "jobs storage_configs studio_settings users galleries photos sessions"; got != want {
		t.Errorf("order = %s, want %s", got, want)
	}
	// A cycle goes last, by name, instead of being lost.
	refs = map[string][]string{"a": {"b"}, "b": {"a"}}
	if got := names(order(tables("b", "a", "c"), refs)); got != "c a b" {
		t.Errorf("cycle order = %s", got)
	}
}

func TestDecodeRejects(t *testing.T) {
	gz := func(s string) io.Reader {
		var buf bytes.Buffer
		zw := gzip.NewWriter(&buf)
		_, _ = zw.Write([]byte(s))
		_ = zw.Close()
		return &buf
	}
	for name, r := range map[string]io.Reader{
		"not gzip":  strings.NewReader(`{"format":"chuno-backup"}`),
		"not ours":  gz(`{"format":"other"}`),
		"too new":   gz(`{"format":"chuno-backup","formatVersion":99}`),
		"cut short": gz(`{"format":"chuno-backup","formatVersion":1,"tables":[`),
	} {
		if _, err := Decode(r); err == nil {
			t.Errorf("%s: no error", name)
		}
	}
}

// studio is a migrated schema with a little of everything in it.
func studio(t *testing.T) (context.Context, *pgxpool.Pool, *db.DB, string) {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping Postgres test")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	schema := "backup_" + hex.EncodeToString(b)
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), "DROP SCHEMA IF EXISTS "+pgx.Identifier{schema}.Sanitize()+" CASCADE")
	})
	if err := db.Migrate(ctx, url, schema, slog.New(slog.NewTextHandler(io.Discard, nil))); err != nil {
		t.Fatal(err)
	}
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	for _, q := range []string{
		"SET LOCAL search_path TO " + pgx.Identifier{schema}.Sanitize(),
		`INSERT INTO users (name, email, password_hash, role) SELECT 'User ' || i, 'u' || i || '@example.com', '$argon2id$hash' || i, 'editor' FROM generate_series(1, 5) i`,
		`INSERT INTO sessions (user_id, device_label, ip) SELECT id, 'Chrome on Mac', '192.0.2.1' FROM users`,
		`INSERT INTO storage_configs (source, provider, endpoint, region, bucket, access_key_id, secret_key_enc)
		 VALUES ('app', 'r2', 'https://x.r2.cloudflarestorage.com', 'auto', 'photos', 'AKID', '\x00ff10'::bytea)`,
		`INSERT INTO galleries (name, event_type, event_date, album_limit, expiry_days, storage_config_id)
		 SELECT 'Gallery ' || i, 'wedding', '2026-12-01', 100, 15, (SELECT id FROM storage_configs) FROM generate_series(1, 3) i`,
		`INSERT INTO jobs (kind, payload) VALUES ('a', '{"x": [1, "two"]}'), ('b', '{}')`,
		`UPDATE studio_settings SET name = 'Friend "Studios"'`,
	} {
		if _, err := tx.Exec(ctx, q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	return ctx, pool, db.New(pool, func(*http.Request) (string, error) { return schema, nil }), schema
}

func TestExportRoundTrip(t *testing.T) {
	ctx, pool, database, schema := studio(t)
	now := time.Date(2026, 12, 11, 2, 0, 0, 0, time.UTC)
	export := func() ([]byte, Summary) {
		t.Helper()
		var buf bytes.Buffer
		var sum Summary
		err := database.Snapshot(ctx, schema, func(tx pgx.Tx) error {
			var err error
			sum, err = Export(ctx, tx, &buf, "v1.2.3", now)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return buf.Bytes(), sum
	}
	file, sum := export()
	b, err := Decode(bytes.NewReader(file))
	if err != nil {
		t.Fatal(err)
	}

	var version int64
	var tables []string
	in := func(q string) string { return strings.ReplaceAll(q, "$schema", pgx.Identifier{schema}.Sanitize()) }
	if err := pool.QueryRow(ctx, in("SELECT max(version_id) FROM $schema.goose_db_version")).Scan(&version); err != nil {
		t.Fatal(err)
	}
	rows, _ := pool.Query(ctx, "SELECT tablename FROM pg_tables WHERE schemaname = $1 AND tablename <> 'goose_db_version' ORDER BY 1", schema)
	tables, err = pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	if b.Format != Format || b.FormatVersion != 1 || b.SchemaVersion != version || b.AppVersion != "v1.2.3" ||
		!b.CreatedAt.Equal(now) || sum.SchemaVersion != version {
		t.Errorf("head = %+v", b)
	}

	// Every table but goose's, with every row.
	var got []string
	pos := map[string]int{}
	for i, tb := range b.Tables {
		got = append(got, tb.Name)
		pos[tb.Name] = i
		var n int
		if err := pool.QueryRow(ctx, in("SELECT count(*) FROM $schema."+pgx.Identifier{tb.Name}.Sanitize())).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if len(tb.Rows) != n || sum.Tables[i] != (TableCount{tb.Name, n}) {
			t.Errorf("%s: %d rows in the file, %d in the table, summary %+v", tb.Name, len(tb.Rows), n, sum.Tables[i])
		}
	}
	slices.Sort(got)
	if !slices.Equal(got, tables) {
		t.Errorf("tables = %v, want %v", got, tables)
	}
	for child, parent := range map[string]string{"sessions": "users", "galleries": "storage_configs", "photos": "gallery_functions"} {
		if pos[parent] > pos[child] {
			t.Errorf("%s comes before %s, which it references", child, parent)
		}
	}

	// Rows in primary key order, and each turns back into the same row.
	users := b.Tables[pos["users"]]
	var ids []string
	for _, r := range users.Rows {
		var u struct{ ID string }
		_ = json.Unmarshal(r, &u)
		ids = append(ids, u.ID)
	}
	if !slices.IsSorted(ids) || len(ids) != 5 || !slices.Equal(users.PrimaryKey, []string{"id"}) || users.Columns[0] != "id" {
		t.Errorf("users: %v, %+v", ids, users)
	}
	for _, name := range []string{"storage_configs", "jobs", "studio_settings", "sessions", "client_devices"} {
		tb := b.Tables[pos[name]]
		for _, r := range tb.Rows {
			var same bool
			q := in(fmt.Sprintf("SELECT EXISTS (SELECT 1 FROM $schema.%[1]s t WHERE t = json_populate_record(NULL::$schema.%[1]s, $1))", pgx.Identifier{name}.Sanitize()))
			if err := pool.QueryRow(ctx, q, string(r)).Scan(&same); err != nil || !same {
				t.Errorf("%s row %s doesn't round-trip: %v", name, r, err)
			}
		}
	}
	// Encrypted keys stay as stored.
	if r := string(b.Tables[pos["storage_configs"]].Rows[0]); !strings.Contains(r, `"secret_key_enc":"\\x00ff10"`) {
		t.Errorf("storage row = %s", r)
	}

	// The same data gives the same file.
	if again, _ := export(); !bytes.Equal(again, file) {
		t.Error("two exports of the same data differ")
	}
}
