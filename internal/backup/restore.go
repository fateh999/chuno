package backup

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"
)

// NewerError is a backup saved by a newer Chuno: its schema has tables or
// columns this server doesn't know yet, so it can't be restored here.
type NewerError struct {
	SchemaVersion int64
	AppVersion    string
}

func (e *NewerError) Error() string {
	return fmt.Sprintf("backup: schema version %d (%s) is newer than this server", e.SchemaVersion, e.AppVersion)
}

// InvalidError is a backup that doesn't fit the studio's tables: damaged,
// or made by hand.
type InvalidError struct{ Reason string }

func (e *InvalidError) Error() string { return "backup: " + e.Reason }

func invalid(format string, args ...any) error { return &InvalidError{fmt.Sprintf(format, args...)} }

// jobsTable is the job queue (internal/jobs). It is restored differently:
// recurring jobs (unique_key set) belong to the running app, which
// scheduled them at start-up, so they stay as they are. The backup's
// one-off jobs come back with new ids and no claim, so they run again.
const jobsTable = "jobs"

// insertChunk is how many rows go in one INSERT.
const insertChunk = 500

// RestoreOptions say what Restore leaves out and what it checks.
type RestoreOptions struct {
	// Latest is the newest schema version this server has
	// (migrations.Latest). A newer backup is refused.
	Latest int64
	// Skip lists tables that are emptied but not restored, like sessions.
	Skip []string
	// SkipJobKinds are one-off jobs not restored, like backups.
	SkipJobKinds []string
	// Before runs once the tables are locked, before anything changes.
	Before func(ctx context.Context, tx pgx.Tx) error
	// After runs once every row is in. Both run in the transaction, so an
	// error from either leaves the data as it was.
	After func(ctx context.Context, tx pgx.Tx) error
}

// CheckVersion refuses a backup newer than latest, before anything else
// happens (Restore checks again).
func CheckVersion(b *Backup, latest int64) error {
	if b.SchemaVersion > latest {
		return &NewerError{b.SchemaVersion, b.AppVersion}
	}
	return nil
}

// Restore replaces every row in tx's schema with the backup's. tx must
// have search_path set to the studio's schema only; Restore does all its
// work in it, so the caller's rollback undoes all of it.
//
// Nothing from the file reaches SQL as text: each table must be one of the
// schema's own (goose's version table is not), each column one of that
// table's, and names are quoted with pgx.Identifier. Rows go in as JSON
// parameters through json_populate_recordset. Tables are emptied children
// first and filled parents first, in the schema's own order, whatever the
// file's order. Tables the backup doesn't have (added by a later migration)
// end up empty.
func Restore(ctx context.Context, tx pgx.Tx, b *Backup, o RestoreOptions) (Summary, error) {
	sum := Summary{SchemaVersion: b.SchemaVersion}
	if err := CheckVersion(b, o.Latest); err != nil {
		return sum, err
	}
	var current int64
	err := tx.QueryRow(ctx, "SELECT coalesce(max(version_id), 0) FROM "+pgx.Identifier{gooseTable}.Sanitize()+" WHERE is_applied").Scan(&current)
	if err != nil {
		return sum, fmt.Errorf("backup: schema version: %w", err)
	}
	if b.SchemaVersion > current {
		return sum, &NewerError{b.SchemaVersion, b.AppVersion}
	}
	tables, err := listTables(ctx, tx)
	if err != nil {
		return sum, err
	}
	files, err := match(b, tables)
	if err != nil {
		return sum, err
	}
	identity, err := identityColumns(ctx, tx)
	if err != nil {
		return sum, err
	}

	// Nobody else writes until the restore commits; reads still work.
	names := make([]string, len(tables))
	for i, t := range tables {
		names[i] = pgx.Identifier{t.Name}.Sanitize()
	}
	if _, err := tx.Exec(ctx, "SET LOCAL lock_timeout = '30s'"); err != nil {
		return sum, err
	}
	if _, err := tx.Exec(ctx, "LOCK TABLE "+strings.Join(names, ", ")+" IN EXCLUSIVE MODE"); err != nil {
		return sum, fmt.Errorf("backup: lock tables: %w", err)
	}
	if o.Before != nil {
		if err := o.Before(ctx, tx); err != nil {
			return sum, err
		}
	}

	for i := len(tables) - 1; i >= 0; i-- {
		q := "DELETE FROM " + names[i]
		if tables[i].Name == jobsTable {
			q += " WHERE unique_key IS NULL"
		}
		if _, err := tx.Exec(ctx, q); err != nil {
			return sum, fmt.Errorf("backup: empty %s: %w", tables[i].Name, err)
		}
	}
	for _, t := range tables {
		f := files[t.Name]
		if f == nil || slices.Contains(o.Skip, t.Name) {
			continue
		}
		cols, where, args := f.Columns, "", []any(nil)
		if t.Name == jobsTable {
			cols = slices.DeleteFunc(slices.Clone(cols), func(c string) bool { return c == "id" || c == "locked_until" })
			where, args = " WHERE r.unique_key IS NULL AND NOT (r.kind = ANY($2))", []any{o.SkipJobKinds}
			if o.SkipJobKinds == nil {
				args = []any{[]string{}}
			}
		}
		n, err := insert(ctx, tx, t.Name, cols, f.Rows, where, args, identity[t.Name])
		if err != nil {
			return sum, err
		}
		sum.Tables = append(sum.Tables, TableCount{t.Name, n})
	}
	if o.After != nil {
		if err := o.After(ctx, tx); err != nil {
			return sum, err
		}
	}
	return sum, nil
}

// match checks the file's tables against the schema's and returns them by
// name.
func match(b *Backup, tables []Table) (map[string]*Table, error) {
	cur := make(map[string]Table, len(tables))
	for _, t := range tables {
		cur[t.Name] = t
	}
	out := map[string]*Table{}
	for i := range b.Tables {
		f := &b.Tables[i]
		t, ok := cur[f.Name]
		if !ok {
			return nil, invalid("unknown table %q", f.Name)
		}
		if out[f.Name] != nil {
			return nil, invalid("table %q is in the file twice", f.Name)
		}
		if len(f.Columns) == 0 {
			return nil, invalid("table %q has no columns", f.Name)
		}
		seen := map[string]bool{}
		for _, c := range f.Columns {
			if !slices.Contains(t.Columns, c) {
				return nil, invalid("unknown column %q in table %q", c, f.Name)
			}
			if seen[c] {
				return nil, invalid("column %q is in table %q twice", c, f.Name)
			}
			seen[c] = true
		}
		out[f.Name] = f
	}
	return out, nil
}

// identityColumns returns each table's GENERATED ALWAYS AS IDENTITY
// columns, which need OVERRIDING SYSTEM VALUE to take the backup's values.
func identityColumns(ctx context.Context, tx pgx.Tx) (map[string][]string, error) {
	rows, err := tx.Query(ctx, `
SELECT c.relname, a.attname::text FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
WHERE c.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = current_schema())
  AND a.attidentity = 'a' AND a.attnum > 0 AND NOT a.attisdropped`)
	if err != nil {
		return nil, fmt.Errorf("backup: list identity columns: %w", err)
	}
	out := map[string][]string{}
	var table, col string
	_, err = pgx.ForEachRow(rows, []any{&table, &col}, func() error {
		out[table] = append(out[table], col)
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("backup: list identity columns: %w", err)
	}
	return out, nil
}

// insert puts rows into table, naming only cols, a chunk at a time. where
// filters on r, the row as the table's type; its parameters start at $2.
// It returns how many rows went in.
func insert(ctx context.Context, tx pgx.Tx, table string, cols []string, rows []json.RawMessage, where string, args []any, identity []string) (int, error) {
	if len(rows) == 0 {
		return 0, nil
	}
	tbl := pgx.Identifier{table}.Sanitize()
	names := make([]string, len(cols))
	from := make([]string, len(cols))
	overriding := ""
	var seq []string
	for i, c := range cols {
		names[i] = pgx.Identifier{c}.Sanitize()
		from[i] = "r." + names[i]
		if slices.Contains(identity, c) {
			overriding = " OVERRIDING SYSTEM VALUE"
			seq = append(seq, c)
		}
	}
	q := "INSERT INTO " + tbl + " (" + strings.Join(names, ", ") + ")" + overriding +
		" SELECT " + strings.Join(from, ", ") + " FROM json_populate_recordset(NULL::" + tbl + ", $1::json) r" + where
	n := 0
	for start := 0; start < len(rows); start += insertChunk {
		chunk := rows[start:min(start+insertChunk, len(rows))]
		var arr strings.Builder
		arr.WriteByte('[')
		for i, r := range chunk {
			if i > 0 {
				arr.WriteByte(',')
			}
			arr.Write(r)
		}
		arr.WriteByte(']')
		tag, err := tx.Exec(ctx, q, append([]any{arr.String()}, args...)...)
		if err != nil {
			return n, fmt.Errorf("backup: restore %s: %w", table, err)
		}
		n += int(tag.RowsAffected())
	}
	// The next generated id comes after the largest restored one.
	for _, c := range seq {
		_, err := tx.Exec(ctx, "SELECT setval(pg_get_serial_sequence($1, $2), (SELECT coalesce(max("+pgx.Identifier{c}.Sanitize()+"), 0) + 1 FROM "+tbl+"), false)", tbl, c)
		if err != nil {
			return n, fmt.Errorf("backup: restore %s: %w", table, err)
		}
	}
	return n, nil
}
