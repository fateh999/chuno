// Package migrations holds the SQL migrations, built into the binary.
//
// Rules (see CLAUDE.md): migrations only add, and never name a schema.
package migrations

import (
	"embed"
	"strconv"
	"strings"
)

// FS holds every migration file.
//
//go:embed *.sql
var FS embed.FS

// Latest is the newest migration's version: the schema this binary writes.
// A backup saved at a later version can't be restored here.
func Latest() int64 {
	entries, _ := FS.ReadDir(".")
	var latest int64
	for _, e := range entries {
		n, _, ok := strings.Cut(e.Name(), "_")
		if v, err := strconv.ParseInt(n, 10, 64); ok && err == nil && v > latest {
			latest = v
		}
	}
	return latest
}
