// Package migrations holds the SQL migrations, built into the binary.
//
// Rules (see CLAUDE.md): migrations only add, and never name a schema.
package migrations

import "embed"

// FS holds every migration file.
//
//go:embed *.sql
var FS embed.FS
