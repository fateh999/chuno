package chuno

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/db/dbgen"
	"github.com/fateh999/chuno/internal/jobs"
	"github.com/fateh999/chuno/internal/storage"
)

// Messages on the gallery settings page.
const (
	msgExtendMax  = "Links can be open for at most %d days from today."
	msgExpiryPast = "Pick a later date: the link would already be closed."
)

// jobDeleteGallery removes a deleted gallery's files from the bucket, then
// its row.
const jobDeleteGallery = "delete_gallery"

// deleteSweepAfter is when a second delete job runs, after every upload
// link signed before the delete has run out: an upload still going when
// the gallery was deleted can add files after the first job.
const deleteSweepAfter = storage.PutValidity + time.Minute

func (g *galleriesAPI) settingsRoutes(r chi.Router) {
	r.Group(func(r chi.Router) {
		r.Use(g.requirePermission(auth.PermGalleriesManage))
		r.Put("/api/galleries/{id}/settings", g.saveSettings)
		r.Post("/api/galleries/{id}/pin", g.newPIN)
		r.Post("/api/galleries/{id}/close", g.close)
		r.Delete("/api/galleries/{id}", g.delete)
	})
}

// jobs registers the gallery jobs on q.
func (g *galleriesAPI) jobs(q *jobs.Queue) {
	q.Handle(jobDeleteGallery, g.deleteGalleryJob)
}

type settingsRequest struct {
	AlbumLimit  int    `json:"albumLimit"`
	AllowMaybe  bool   `json:"allowMaybe"`
	ExpiryDays  int    `json:"expiryDays"`
	PIN         bool   `json:"pin"`
	Watermark   bool   `json:"watermark"`
	FullQuality bool   `json:"fullQuality"`
	Downloads   string `json:"downloads"`
}

// check returns the first bad field and its message for row's settings at
// time now.
func (req *settingsRequest) check(row dbgen.Gallery, limits Limits, now time.Time) (field, msg string) {
	if req.AlbumLimit < 1 || req.AlbumLimit > maxAlbumLimit {
		return "albumLimit", msgAlbumLimit
	}
	// Extending can take a link past the form's limit: keeping that is fine.
	unchanged := req.ExpiryDays == int(row.ExpiryDays)
	if !unchanged && (req.ExpiryDays < 1 || req.ExpiryDays > limits.expiryDays()) {
		return "expiryDays", fmt.Sprintf(msgExpiryDays, limits.expiryDays())
	}
	if row.FirstSharedAt.Valid && !unchanged {
		if exp := expiresAt(&row.FirstSharedAt.Time, req.ExpiryDays); !exp.After(now) {
			return "expiryDays", msgExpiryPast
		}
	}
	if req.Downloads != "off" && req.Downloads != "picks" && req.Downloads != "all" {
		return "downloads", msgDownloads
	}
	return "", ""
}

// PUT /api/galleries/{id}/settings
func (g *galleriesAPI) saveSettings(w http.ResponseWriter, r *http.Request) {
	var req settingsRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	limits, err := g.limits(r)
	if err != nil {
		g.serverError(w, r, err)
		return
	}
	g.change(w, r, func(q *dbgen.Queries, row dbgen.Gallery) (dbgen.Gallery, error) {
		if field, msg := req.check(row, limits, time.Now()); msg != "" {
			return row, errInvalid{field, msg}
		}
		pin := row.Pin
		if req.PIN && pin == nil {
			pin = pinFor(true)
		}
		return q.UpdateGallerySettings(r.Context(), dbgen.UpdateGallerySettingsParams{
			ID: row.ID, AlbumLimit: int32(req.AlbumLimit), AllowMaybe: req.AllowMaybe, //nolint:gosec // G115: checked
			ExpiryDays: int32(req.ExpiryDays), PinEnabled: req.PIN, Pin: pin, //nolint:gosec // G115: checked
			Watermark: req.Watermark, FullQuality: req.FullQuality, Downloads: req.Downloads,
		})
	})
}

// POST /api/galleries/{id}/pin: a new PIN. Phones that entered the old one
// are asked again (#17).
func (g *galleriesAPI) newPIN(w http.ResponseWriter, r *http.Request) {
	g.change(w, r, func(q *dbgen.Queries, row dbgen.Gallery) (dbgen.Gallery, error) {
		return q.UpdateGallerySettings(r.Context(), dbgen.UpdateGallerySettingsParams{
			ID: row.ID, AlbumLimit: row.AlbumLimit, AllowMaybe: row.AllowMaybe, ExpiryDays: row.ExpiryDays,
			PinEnabled: row.PinEnabled, Pin: pinFor(true),
			Watermark: row.Watermark, FullQuality: row.FullQuality, Downloads: row.Downloads,
		})
	})
}

// POST /api/galleries/{id}/close: selections close now. The link stops
// working; picks are kept. Closing a closed gallery changes nothing.
func (g *galleriesAPI) close(w http.ResponseWriter, r *http.Request) {
	id, ok := galleryID(w, r)
	if !ok {
		return
	}
	var p galleryPage
	err := g.db.Tx(r, func(q *dbgen.Queries) error {
		row, err := q.GetGallery(r.Context(), id)
		if err != nil {
			return err
		}
		if row.Status != statusClosed {
			if row, err = q.CloseGallery(r.Context(), id); err != nil {
				return err
			}
			g.logger.InfoContext(r.Context(), "gallery closed", "gallery_id", id.String(), "user_id", userOf(r).ID)
		}
		p, err = g.page(r, q, row)
		return err
	})
	g.writePage(w, r, p, err)
}

// deleteJob is a delete_gallery job's payload. The storage row is kept in
// it: the second run happens after the gallery row is gone.
type deleteJob struct {
	GalleryID       string `json:"galleryId"`
	StorageConfigID string `json:"storageConfigId"`
}

// DELETE /api/galleries/{id}: the gallery is hidden at once; a job removes
// its files from the bucket, then its row and photos.
func (g *galleriesAPI) delete(w http.ResponseWriter, r *http.Request) {
	id, ok := galleryID(w, r)
	if !ok {
		return
	}
	err := g.db.Tx(r, func(q *dbgen.Queries) error {
		row, err := q.MarkGalleryDeleted(r.Context(), id)
		if err != nil {
			return err
		}
		job := deleteJob{GalleryID: id.String(), StorageConfigID: row.StorageConfigID.String()}
		if err := jobs.Enqueue(r.Context(), q, jobDeleteGallery, job, jobs.Options{}); err != nil {
			return err
		}
		return jobs.Enqueue(r.Context(), q, jobDeleteGallery, job, jobs.Options{RunAt: time.Now().Add(deleteSweepAfter)})
	})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		writeJSON(w, http.StatusNotFound, apiError{Error: msgNotFound})
		return
	case err != nil:
		g.serverError(w, r, err)
		return
	}
	g.logger.InfoContext(r.Context(), "gallery deleted", "gallery_id", id.String(), "user_id", userOf(r).ID)
	if g.queue != nil {
		g.queue.Wake()
	}
	w.WriteHeader(http.StatusNoContent)
}

// deleteGalleryJob removes the gallery's folder from its bucket, then the
// gallery row (photos go with it). Each step is safe to repeat.
func (g *galleriesAPI) deleteGalleryJob(ctx context.Context, j jobs.Job) error {
	var p deleteJob
	if err := j.Decode(&p); err != nil {
		return err
	}
	var gid, sid pgtype.UUID
	if err := gid.Scan(p.GalleryID); err != nil {
		return err
	}
	if err := sid.Scan(p.StorageConfigID); err != nil {
		return err
	}
	var sc dbgen.StorageConfig
	err := g.db.InSchema(ctx, j.Schema, func(q *dbgen.Queries) error {
		var err error
		sc, err = q.GetStorageConfig(ctx, sid)
		return err
	})
	if err != nil {
		return err
	}
	bucket, err := g.bucketFor(&sc)
	if err != nil {
		return err
	}
	n, err := bucket.DeleteFolder(ctx, g.client, "galleries/"+p.GalleryID)
	if err != nil {
		return err
	}
	g.logger.InfoContext(ctx, "gallery files removed", "gallery_id", p.GalleryID, "files", n)
	return g.db.InSchema(ctx, j.Schema, func(q *dbgen.Queries) error {
		return q.RemoveDeletedGallery(ctx, gid)
	})
}
