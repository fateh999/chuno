// Package backup exports a studio's data as one file, for nightly backups.
//
// # Format
//
// A backup is a gzip-compressed JSON document (no pg_dump: it works on any
// host and from a distroless image):
//
//	{
//	  "format": "chuno-backup",
//	  "formatVersion": 1,
//	  "schemaVersion": 17,
//	  "appVersion": "v1.4.0",
//	  "createdAt": "2026-12-11T02:00:00.123456Z",
//	  "tables": [
//	    {"name": "users", "columns": ["id", "name", …], "primaryKey": ["id"],
//	     "rows": [{"id": "…", "name": "…", …}, …]},
//	    …
//	  ]
//	}
//
// schemaVersion is the goose migration version the data was saved at. The
// file holds every ordinary table in the studio's schema except goose's own
// version table. Tables come parents first (a table after every table its
// foreign keys point to), then by name; rows come in primary key order. The
// same data always gives the same tables and rows, byte for byte.
//
// Each row is Postgres's row_to_json of the row, so
// json_populate_record(NULL::<table>, row) gives back the same values:
// bytea as "\\x…" hex, timestamps with their offset, jsonb as JSON. Values
// are saved as stored. Password hashes stay hashed, and app storage keys stay
// encrypted under SECRET_KEY, so they only work again with the same
// SECRET_KEY. Treat a backup as private.
//
// Restore (restore.go) puts a backup back into a schema migrated to
// schemaVersion or later (migrations only add), in one transaction. It
// names only the listed columns and checks every name against the schema
// first, so a crafted file can't reach SQL.
package backup

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Format and FormatVersion name the file format. A change a reader of an
// older version can't follow gets a new FormatVersion.
const (
	Format        = "chuno-backup"
	FormatVersion = 1
)

// gooseTable is goose's version table: its rows are not data.
const gooseTable = "goose_db_version"

// Querier runs queries: a pgx.Tx, ideally a read-only snapshot with
// search_path set to the studio's schema.
type Querier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// Table is one table in a backup.
type Table struct {
	Name       string            `json:"name"`
	Columns    []string          `json:"columns"`
	PrimaryKey []string          `json:"primaryKey"`
	Rows       []json.RawMessage `json:"rows"`
}

// Backup is a whole backup file, as Decode reads it.
type Backup struct {
	Format        string    `json:"format"`
	FormatVersion int       `json:"formatVersion"`
	SchemaVersion int64     `json:"schemaVersion"`
	AppVersion    string    `json:"appVersion"`
	CreatedAt     time.Time `json:"createdAt"`
	Tables        []Table   `json:"tables"`
}

// Summary is what Export wrote: rows per table, in file order.
type Summary struct {
	SchemaVersion int64
	Tables        []TableCount
}

// TableCount is one table's row count.
type TableCount struct {
	Name string
	Rows int
}

// Export writes the backup of the schema q runs in to w, gzip-compressed.
// Rows stream from Postgres to w one at a time.
func Export(ctx context.Context, q Querier, w io.Writer, appVersion string, now time.Time) (Summary, error) {
	var sum Summary
	err := q.QueryRow(ctx, "SELECT coalesce(max(version_id), 0) FROM "+pgx.Identifier{gooseTable}.Sanitize()+" WHERE is_applied").
		Scan(&sum.SchemaVersion)
	if err != nil {
		return sum, fmt.Errorf("backup: schema version: %w", err)
	}
	tables, err := listTables(ctx, q)
	if err != nil {
		return sum, err
	}

	zw := gzip.NewWriter(w)
	ew := &errWriter{w: zw}
	head, _ := json.Marshal(map[string]any{
		"format": Format, "formatVersion": FormatVersion, "schemaVersion": sum.SchemaVersion,
		"appVersion": appVersion, "createdAt": now.UTC(),
	})
	// The head without its closing brace, then the tables.
	ew.write(string(head[:len(head)-1]))
	ew.write(`,"tables":[`)
	for i, t := range tables {
		if i > 0 {
			ew.write(",")
		}
		n, err := writeTable(ctx, q, ew, t)
		if err != nil {
			return sum, err
		}
		sum.Tables = append(sum.Tables, TableCount{t.Name, n})
	}
	ew.write("]}\n")
	if ew.err != nil {
		return sum, fmt.Errorf("backup: write: %w", ew.err)
	}
	if err := zw.Close(); err != nil {
		return sum, fmt.Errorf("backup: write: %w", err)
	}
	return sum, nil
}

func writeTable(ctx context.Context, q Querier, ew *errWriter, t Table) (int, error) {
	meta, _ := json.Marshal(Table{Name: t.Name, Columns: t.Columns, PrimaryKey: t.PrimaryKey})
	// Drop the empty rows array ("rows":null}) to stream the real ones.
	ew.write(strings.TrimSuffix(string(meta), "null}"))
	ew.write("[")

	order := "t::text"
	if len(t.PrimaryKey) > 0 {
		cols := make([]string, len(t.PrimaryKey))
		for i, c := range t.PrimaryKey {
			cols[i] = "t." + pgx.Identifier{c}.Sanitize()
		}
		order = strings.Join(cols, ", ")
	}
	rows, err := q.Query(ctx, "SELECT row_to_json(t)::text FROM "+pgx.Identifier{t.Name}.Sanitize()+" t ORDER BY "+order)
	if err != nil {
		return 0, fmt.Errorf("backup: read %s: %w", t.Name, err)
	}
	defer rows.Close()
	n := 0
	for rows.Next() {
		var row string
		if err := rows.Scan(&row); err != nil {
			return n, fmt.Errorf("backup: read %s: %w", t.Name, err)
		}
		if n > 0 {
			ew.write(",")
		}
		ew.write(row)
		n++
		if ew.err != nil {
			return n, fmt.Errorf("backup: write: %w", ew.err)
		}
	}
	if err := rows.Err(); err != nil {
		return n, fmt.Errorf("backup: read %s: %w", t.Name, err)
	}
	ew.write("]}")
	return n, nil
}

// listTables returns the schema's tables with their columns and primary
// keys, in file order.
func listTables(ctx context.Context, q Querier) ([]Table, error) {
	rows, err := q.Query(ctx, `
SELECT c.relname,
       array(SELECT a.attname::text FROM pg_attribute a
             WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum),
       coalesce(array(SELECT a.attname::text FROM pg_index i
             CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(attnum, ord)
             JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
             WHERE i.indrelid = c.oid AND i.indisprimary ORDER BY k.ord), '{}')
FROM pg_class c
WHERE c.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = current_schema()) AND c.relkind IN ('r', 'p') AND NOT c.relispartition
  AND c.relname <> $1`, gooseTable)
	if err != nil {
		return nil, fmt.Errorf("backup: list tables: %w", err)
	}
	tables, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Table, error) {
		var t Table
		err := r.Scan(&t.Name, &t.Columns, &t.PrimaryKey)
		return t, err
	})
	if err != nil {
		return nil, fmt.Errorf("backup: list tables: %w", err)
	}

	refs := map[string][]string{}
	rows, err = q.Query(ctx, `
SELECT child.relname, parent.relname
FROM pg_constraint con
JOIN pg_class child ON child.oid = con.conrelid
JOIN pg_class parent ON parent.oid = con.confrelid
WHERE con.contype = 'f' AND child.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = current_schema())
  AND parent.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = current_schema())`)
	if err != nil {
		return nil, fmt.Errorf("backup: list foreign keys: %w", err)
	}
	var child, parent string
	_, err = pgx.ForEachRow(rows, []any{&child, &parent}, func() error {
		refs[child] = append(refs[child], parent)
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("backup: list foreign keys: %w", err)
	}
	return order(tables, refs), nil
}

// order puts tables parents first, then by name. refs maps a table to the
// tables it references. A cycle (not in Chuno's schema) can't be put in
// order; its tables go last, by name.
func order(tables []Table, refs map[string][]string) []Table {
	byName := map[string]Table{}
	for _, t := range tables {
		byName[t.Name] = t
	}
	waiting := map[string]int{}       // references to tables not yet placed
	children := map[string][]string{} // parent -> tables referencing it
	for _, t := range tables {
		for _, p := range refs[t.Name] {
			if _, ok := byName[p]; !ok || p == t.Name {
				continue // not exported, or a table referencing itself
			}
			waiting[t.Name]++
			children[p] = append(children[p], t.Name)
		}
	}
	var ready, out []string
	for _, t := range tables {
		if waiting[t.Name] == 0 {
			ready = append(ready, t.Name)
		}
	}
	placed := map[string]bool{}
	for len(ready) > 0 {
		slices.Sort(ready)
		name := ready[0]
		ready = ready[1:]
		out = append(out, name)
		placed[name] = true
		for _, c := range children[name] {
			if waiting[c]--; waiting[c] == 0 {
				ready = append(ready, c)
			}
		}
	}
	var rest []string
	for _, t := range tables {
		if !placed[t.Name] {
			rest = append(rest, t.Name)
		}
	}
	slices.Sort(rest)
	result := make([]Table, 0, len(tables))
	for _, name := range append(out, rest...) {
		result = append(result, byName[name])
	}
	return result
}

// Decode reads a whole backup into memory. It is for tests and restore.
func Decode(r io.Reader) (*Backup, error) {
	zr, err := gzip.NewReader(r)
	if err != nil {
		return nil, fmt.Errorf("backup: not a gzip file: %w", err)
	}
	var b Backup
	if err := json.NewDecoder(&capped{r: zr, left: MaxSize}).Decode(&b); err != nil {
		return nil, fmt.Errorf("backup: %w", err)
	}
	if b.Format != Format {
		return nil, errors.New("backup: not a Chuno Photos backup")
	}
	if b.FormatVersion > FormatVersion {
		return nil, fmt.Errorf("backup: made by a newer Chuno Photos (format %d)", b.FormatVersion)
	}
	return &b, nil
}

// MaxSize caps a backup once unzipped, so a crafted file can't fill memory.
// A real studio's data is a small fraction of it.
const MaxSize = 1 << 30

// ErrTooLarge is a backup past MaxSize.
var ErrTooLarge = errors.New("backup: file is too large")

// capped reads at most left bytes from r, then fails with ErrTooLarge.
type capped struct {
	r    io.Reader
	left int64
}

func (c *capped) Read(p []byte) (int, error) {
	if c.left <= 0 {
		return 0, ErrTooLarge
	}
	if int64(len(p)) > c.left {
		p = p[:c.left]
	}
	n, err := c.r.Read(p)
	c.left -= int64(n)
	return n, err
}

// errWriter keeps the first write error, so the export checks once.
type errWriter struct {
	w   io.Writer
	err error
}

func (e *errWriter) write(s string) {
	if e.err == nil {
		_, e.err = io.WriteString(e.w, s)
	}
}
