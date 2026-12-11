package backup

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/fateh999/chuno/internal/db"
	"github.com/fateh999/chuno/migrations"
)

// restoreTest is a studio with a backup of it taken at the start.
type restoreTest struct {
	t      *testing.T
	ctx    context.Context
	pool   *pgxpool.Pool
	db     *db.DB
	schema string
	backup *Backup
}

func newRestoreTest(t *testing.T) *restoreTest {
	t.Helper()
	ctx, pool, database, schema := studio(t)
	r := &restoreTest{t: t, ctx: ctx, pool: pool, db: database, schema: schema}
	r.exec(`INSERT INTO jobs (kind, unique_key, every_seconds) VALUES ('nightly', 'nightly', 86400)`)
	// A one-off job that was running when the backup was made.
	r.exec(`UPDATE jobs SET locked_until = now() + interval '1 minute', attempts = 1 WHERE kind = 'a'`)
	r.backup = r.export()
	return r
}

func (r *restoreTest) export() *Backup {
	r.t.Helper()
	var buf bytes.Buffer
	err := r.db.Snapshot(r.ctx, r.schema, func(tx pgx.Tx) error {
		_, err := Export(r.ctx, tx, &buf, "v1.2.3", time.Now())
		return err
	})
	if err != nil {
		r.t.Fatal(err)
	}
	b, err := Decode(&buf)
	if err != nil {
		r.t.Fatal(err)
	}
	return b
}

func (r *restoreTest) exec(q string, args ...any) {
	r.t.Helper()
	err := r.db.Write(r.ctx, r.schema, func(tx pgx.Tx) error {
		_, err := tx.Exec(r.ctx, q, args...)
		return err
	})
	if err != nil {
		r.t.Fatalf("%s: %v", q, err)
	}
}

func (r *restoreTest) count(q string, args ...any) int {
	r.t.Helper()
	var n int
	err := r.db.Write(r.ctx, r.schema, func(tx pgx.Tx) error { return tx.QueryRow(r.ctx, q, args...).Scan(&n) })
	if err != nil {
		r.t.Fatalf("%s: %v", q, err)
	}
	return n
}

func (r *restoreTest) restore(b *Backup, o RestoreOptions) error {
	if o.Latest == 0 {
		o.Latest = migrations.Latest()
	}
	return r.db.Write(r.ctx, r.schema, func(tx pgx.Tx) error {
		_, err := Restore(r.ctx, tx, b, o)
		return err
	})
}

// rows returns a table's rows from a backup, as text.
func rows(b *Backup, table string) []string {
	for _, t := range b.Tables {
		if t.Name == table {
			out := make([]string, len(t.Rows))
			for i, r := range t.Rows {
				out[i] = string(r)
			}
			return out
		}
	}
	return nil
}

// clone copies a backup deeply enough to change its tables.
func clone(b *Backup) *Backup {
	c := *b
	c.Tables = make([]Table, len(b.Tables))
	for i, t := range b.Tables {
		t.Columns = slices.Clone(t.Columns)
		t.Rows = slices.Clone(t.Rows)
		c.Tables[i] = t
	}
	return &c
}

func table(b *Backup, name string) *Table {
	for i := range b.Tables {
		if b.Tables[i].Name == name {
			return &b.Tables[i]
		}
	}
	return nil
}

// Changes after the backup are undone; sessions are emptied, not restored;
// recurring jobs stay and one-off jobs come back from the file.
func TestRestoreRoundTrip(t *testing.T) {
	r := newRestoreTest(t)
	r.exec(`DELETE FROM galleries WHERE name = 'Gallery 2'`)
	r.exec(`UPDATE studio_settings SET name = 'Renamed'`)
	r.exec(`INSERT INTO users (name, email, password_hash, role) VALUES ('New', 'new@example.com', 'x', 'editor')`)
	r.exec(`INSERT INTO jobs (kind) VALUES ('delete_gallery'), ('backup_now')`)

	err := r.restore(r.backup, RestoreOptions{Skip: []string{"sessions"}, SkipJobKinds: []string{"b"}})
	if err != nil {
		t.Fatal(err)
	}
	after := r.export()
	for _, name := range []string{"users", "galleries", "storage_configs", "studio_settings", "photos"} {
		if got, want := rows(after, name), rows(r.backup, name); !slices.Equal(got, want) {
			t.Errorf("%s after restore:\n%v\nwant\n%v", name, got, want)
		}
	}
	if n := r.count(`SELECT count(*) FROM sessions`); n != 0 {
		t.Errorf("%d sessions after restore", n)
	}
	// The recurring job is the app's own row, untouched; of the one-off
	// jobs, the backup's 'a' is back with no claim and 'b' was skipped.
	var kinds []string
	err = r.db.Write(r.ctx, r.schema, func(tx pgx.Tx) error {
		rows, _ := tx.Query(r.ctx, `SELECT kind || ':' || (locked_until IS NULL) || ':' || coalesce(unique_key, '-') FROM jobs ORDER BY kind`)
		kinds, err = pgx.CollectRows(rows, pgx.RowTo[string])
		return err
	})
	if err != nil || strings.Join(kinds, " ") != "a:true:- nightly:true:nightly" {
		t.Errorf("jobs after restore = %v, %v", kinds, err)
	}
	// New jobs get ids after the restored ones.
	r.exec(`INSERT INTO jobs (kind) VALUES ('c')`)
	if n := r.count(`SELECT count(*) FROM jobs WHERE id > (SELECT max(id) FROM jobs WHERE kind <> 'c')`); n != 1 {
		t.Error("a new job's id isn't the largest")
	}
}

func TestRestoreRefusesNewerSchema(t *testing.T) {
	r := newRestoreTest(t)
	r.exec(`UPDATE studio_settings SET name = 'Now'`)
	newer := clone(r.backup)
	newer.SchemaVersion = migrations.Latest() + 1
	newer.AppVersion = "v9.0.0"
	err := r.restore(newer, RestoreOptions{})
	var ne *NewerError
	if !errors.As(err, &ne) || ne.AppVersion != "v9.0.0" {
		t.Fatalf("err = %v", err)
	}
	// This server knows the version, but the schema isn't migrated that far.
	err = r.restore(newer, RestoreOptions{Latest: newer.SchemaVersion})
	if !errors.As(err, &ne) {
		t.Fatalf("unmigrated schema: err = %v", err)
	}
	if n := r.count(`SELECT count(*) FROM studio_settings WHERE name = 'Now'`); n != 1 {
		t.Error("the refused restore changed the data")
	}
}

// A crafted file can't name a table or column the schema doesn't have, so
// nothing in it reaches SQL as text.
func TestRestoreRefusesCraftedFiles(t *testing.T) {
	r := newRestoreTest(t)
	cases := map[string]func(b *Backup){
		"unknown table": func(b *Backup) {
			b.Tables = append(b.Tables, Table{Name: "pg_authid", Columns: []string{"rolname"}})
		},
		"goose's table": func(b *Backup) {
			b.Tables = append(b.Tables, Table{Name: "goose_db_version", Columns: []string{"version_id"}, Rows: []json.RawMessage{[]byte(`{"version_id":999}`)}})
		},
		"injected table name": func(b *Backup) {
			b.Tables = append(b.Tables, Table{Name: `users" (id) VALUES (NULL); DROP TABLE galleries; --`, Columns: []string{"id"}})
		},
		"unknown column": func(b *Backup) {
			u := table(b, "users")
			u.Columns = append(u.Columns, "is_admin")
		},
		"injected column": func(b *Backup) {
			u := table(b, "users")
			u.Columns = append(u.Columns, `name") SELECT 1; DROP TABLE galleries; --`)
		},
		"column twice": func(b *Backup) {
			u := table(b, "users")
			u.Columns = append(u.Columns, "name")
		},
		"table twice": func(b *Backup) {
			b.Tables = append(b.Tables, *table(b, "users"))
		},
		"no columns": func(b *Backup) {
			table(b, "users").Columns = nil
		},
	}
	for name, change := range cases {
		b := clone(r.backup)
		change(b)
		err := r.restore(b, RestoreOptions{})
		if _, ok := errors.AsType[*InvalidError](err); !ok {
			t.Errorf("%s: err = %v", name, err)
		}
	}
	if n := r.count(`SELECT count(*) FROM galleries`); n != 3 {
		t.Errorf("%d galleries after refused restores", n)
	}
	if n := r.count(`SELECT count(*) FROM sessions`); n != 5 {
		t.Errorf("%d sessions after refused restores", n)
	}
}

// A failure partway leaves every table as it was: the restore is one
// transaction.
func TestRestoreAllOrNothing(t *testing.T) {
	r := newRestoreTest(t)
	r.exec(`DELETE FROM galleries WHERE name = 'Gallery 3'`)
	r.exec(`INSERT INTO users (name, email, password_hash, role) VALUES ('New', 'new@example.com', 'x', 'editor')`)
	before := r.export()

	// galleries goes in after users and storage_configs; one of its rows
	// breaks a CHECK constraint.
	bad := clone(r.backup)
	g := table(bad, "galleries")
	g.Rows[len(g.Rows)-1] = json.RawMessage(strings.Replace(string(g.Rows[len(g.Rows)-1]), `"album_limit":100`, `"album_limit":0`, 1))
	// A row that isn't an object.
	notObject := clone(r.backup)
	table(notObject, "users").Rows[0] = json.RawMessage(`[1,2]`)
	// A value of the wrong type.
	wrongType := clone(r.backup)
	u := table(wrongType, "users")
	u.Rows[0] = json.RawMessage(strings.Replace(string(u.Rows[0]), `"created_at":"`, `"created_at":"not a time`, 1))

	failAfter := errors.New("after failed")
	for name, run := range map[string]func() error{
		"check constraint": func() error { return r.restore(bad, RestoreOptions{}) },
		"not an object":    func() error { return r.restore(notObject, RestoreOptions{}) },
		"wrong type":       func() error { return r.restore(wrongType, RestoreOptions{}) },
		"after hook": func() error {
			return r.restore(r.backup, RestoreOptions{After: func(context.Context, pgx.Tx) error { return failAfter }})
		},
		"before hook": func() error {
			return r.restore(r.backup, RestoreOptions{Before: func(context.Context, pgx.Tx) error { return failAfter }})
		},
	} {
		if err := run(); err == nil {
			t.Errorf("%s: restore worked", name)
		}
		now := r.export()
		for i, tb := range before.Tables {
			if !slices.Equal(rows(now, tb.Name), rows(before, tb.Name)) {
				t.Errorf("%s: table %s changed", name, before.Tables[i].Name)
			}
		}
	}
}

func TestMigrationsLatest(t *testing.T) {
	entries, err := migrations.FS.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	got := migrations.Latest()
	newest := slices.ContainsFunc(entries, func(e fs.DirEntry) bool { return strings.HasPrefix(e.Name(), fmt.Sprintf("%05d_", got)) })
	if got < 18 || !newest {
		t.Errorf("Latest = %d, with %d files", got, len(entries))
	}
}

func TestDecodeRefusesHugeFiles(t *testing.T) {
	c := &capped{r: strings.NewReader("0123456789"), left: 4}
	var buf bytes.Buffer
	if _, err := buf.ReadFrom(c); !errors.Is(err, ErrTooLarge) || buf.String() != "0123" {
		t.Errorf("capped read %q, %v", buf.String(), err)
	}
}
