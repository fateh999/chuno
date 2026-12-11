package chuno

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/fateh999/chuno/internal/db/dbgen"
	"github.com/fateh999/chuno/internal/jobs"
	"github.com/fateh999/chuno/internal/storage"
)

// Automatic photo cleanup (#29). Once a day a job removes a gallery's photos
// from its bucket 7 days after the family submits, or 14 days after the link
// expires, whichever comes first (PhotosDue). The photo rows stay, so the
// selection and the CSV keep their filenames; only the files go, and
// galleries.photos_removed_at records when.
const (
	jobRemovePhotos = "remove_photos"
	// removePhotosHour is 3 AM server time, an hour after the nightly
	// backup (backupHour).
	removePhotosHour = 3
)

// Messages for a gallery whose photos were removed: the team's, and the
// family's.
const (
	msgPhotosRemoved       = "This gallery's photos were removed. Selections and the CSV are kept."
	msgUploadRemoved       = "This gallery's photos were removed, so photos can't be added. Make a new gallery instead."
	msgClientPhotosRemoved = "These photos were removed. Your picks are saved with the studio."
)

// photosRemoved reports whether row's photos were removed by the cleanup.
// Nothing signs links to its files after that.
func photosRemoved(row dbgen.Gallery) bool { return row.PhotosRemovedAt.Valid }

// cleanupJobs registers the daily cleanup on q. It reads the time from q's
// clock, so tests can move it.
func (g *galleriesAPI) cleanupJobs(q *jobs.Queue) {
	q.Daily(jobRemovePhotos, removePhotosHour, 0, func(ctx context.Context, j jobs.Job) error {
		return g.removeDuePhotos(ctx, j.Schema, q.Now())
	})
}

// removeDuePhotos removes the photos of every gallery due at now. Each
// gallery's files go first, then it is marked, so a failure leaves it due
// for the retry. One gallery's failure doesn't stop the others; the job
// fails at the end, so the queue tries again.
func (g *galleriesAPI) removeDuePhotos(ctx context.Context, schema string, now time.Time) error {
	var due []dbgen.PhotosDueRow
	err := g.db.InSchema(ctx, schema, func(q *dbgen.Queries) error {
		var err error
		due, err = q.PhotosDue(ctx, dbgen.PhotosDueParams{Now: ts(now), UploadsBefore: ts(now.Add(-storage.PutValidity))})
		return err
	})
	if err != nil {
		return err
	}
	var errs []error
	for _, d := range due {
		if err := g.removePhotos(ctx, schema, d, now); err != nil {
			g.logger.ErrorContext(ctx, "gallery photos not removed", "gallery_id", d.ID.String(), "err", err)
			errs = append(errs, fmt.Errorf("gallery %s: %w", d.ID.String(), err))
		}
	}
	return errors.Join(errs...)
}

// removePhotos deletes one gallery's folder from its own bucket, then marks
// its photos removed. Both steps are safe to repeat.
func (g *galleriesAPI) removePhotos(ctx context.Context, schema string, d dbgen.PhotosDueRow, now time.Time) error {
	var sc dbgen.StorageConfig
	err := g.db.InSchema(ctx, schema, func(q *dbgen.Queries) error {
		var err error
		sc, err = q.GetStorageConfig(ctx, d.StorageConfigID)
		return err
	})
	if err != nil {
		return err
	}
	bucket, err := g.bucketFor(&sc)
	if err != nil {
		return err
	}
	n, err := bucket.DeleteFolder(ctx, g.client, "galleries/"+d.ID.String())
	if err != nil {
		return err
	}
	err = g.db.InSchema(ctx, schema, func(q *dbgen.Queries) error {
		return q.MarkPhotosRemoved(ctx, dbgen.MarkPhotosRemovedParams{ID: d.ID, RemovedAt: ts(now)})
	})
	if err == nil {
		g.logger.InfoContext(ctx, "gallery photos removed", "gallery_id", d.ID.String(), "files", n)
	}
	return err
}
