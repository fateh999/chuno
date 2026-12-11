package chuno

import (
	"cmp"
	"encoding/csv"
	"fmt"
	"mime"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/fateh999/chuno/internal/db/dbgen"
)

// utf8BOM starts the file, for Excel.
const utf8BOM = "\xef\xbb\xbf"

// exportHeader is the CSV's first row. The AI instructions (web/src/export.ts)
// name these columns: keep them in step.
var exportHeader = []string{"function", "filename", "status", "picked_at"}

// exportPicks loads a gallery and its picked and Maybe photos, in gallery
// order then natural filename order. On an error it has written the response.
func (g *galleriesAPI) exportPicks(w http.ResponseWriter, r *http.Request) (dbgen.Gallery, []dbgen.ExportPicksRow, bool) {
	id, ok := galleryID(w, r)
	if !ok {
		return dbgen.Gallery{}, nil, false
	}
	var row dbgen.Gallery
	var picks []dbgen.ExportPicksRow
	err := g.db.Tx(r, func(q *dbgen.Queries) error {
		var err error
		if row, err = q.GetGallery(r.Context(), id); err != nil {
			return err
		}
		picks, err = q.ExportPicks(r.Context(), id)
		return err
	})
	if err != nil {
		g.writePage(w, r, galleryPage{}, err)
		return row, nil, false
	}
	slices.SortFunc(picks, func(a, b dbgen.ExportPicksRow) int {
		return cmp.Or(cmp.Compare(a.Position, b.Position), strings.Compare(a.Function, b.Function), naturalCompare(a.Filename, b.Filename))
	})
	return row, picks, true
}

// exportPick is one row of the CSV, for the browser's "Copy picks to a
// folder" (web/src/copyPicks.ts). The original's size tells same-named files
// in one function apart; it is 0 for photos uploaded before it was kept.
type exportPick struct {
	Function      string `json:"function"`
	Filename      string `json:"filename"`
	Status        string `json:"status"`
	OriginalBytes int64  `json:"originalBytes"`
}

// GET /api/galleries/{id}/export.json: the CSV's rows, with each original's
// size. The browser copies the originals itself: no photo comes here.
func (g *galleriesAPI) exportJSON(w http.ResponseWriter, r *http.Request) {
	_, picks, ok := g.exportPicks(w, r)
	if !ok {
		return
	}
	out := make([]exportPick, 0, len(picks))
	for _, p := range picks {
		e := exportPick{Function: p.Function, Filename: p.Filename, Status: p.Status}
		if p.OriginalBytes != nil {
			e.OriginalBytes = *p.OriginalBytes
		}
		out = append(out, e)
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"picks": out})
}

// GET /api/galleries/{id}/export.csv: the family's picks and Maybe photos,
// for copying the originals. Before the family sends, it has the picks so
// far. UTF-8 with a byte order mark, so Excel reads Hindi filenames too.
func (g *galleriesAPI) export(w http.ResponseWriter, r *http.Request) {
	row, picks, ok := g.exportPicks(w, r)
	if !ok {
		return
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": exportName(row.Name)}))
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write([]byte(utf8BOM))
	cw := csv.NewWriter(w)
	_ = cw.Write(exportHeader)
	for _, p := range picks {
		_ = cw.Write([]string{p.Function, p.Filename, p.Status, p.SetAt.Time.UTC().Format(time.RFC3339)})
	}
	cw.Flush()
	if err := cw.Error(); err != nil {
		g.logger.WarnContext(r.Context(), "export cut short", "gallery_id", row.ID.String(), "err", err)
	}
}

// exportName is the CSV's file name: the gallery's name, without the
// characters file systems refuse.
func exportName(gallery string) string {
	name := strings.Map(func(c rune) rune {
		if strings.ContainsRune(`/\:*?"<>|`, c) || c < ' ' {
			return '-'
		}
		return c
	}, strings.TrimSpace(gallery))
	if name == "" {
		name = "Gallery"
	}
	return fmt.Sprintf("%s - picks.csv", name)
}
