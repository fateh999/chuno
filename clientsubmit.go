package chuno

import (
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/fateh999/chuno/internal/db/dbgen"
	"github.com/fateh999/chuno/internal/jobs"
)

// msgNothingPicked refuses sending an empty selection.
const msgNothingPicked = "Select at least one photo before sending."

// POST /api/client/{token}/submit {deviceId}: the family sends the
// selection. It locks for every phone until the studio reopens it. Sending
// again changes nothing, so a retry after a lost answer is safe.
func (c *clientAPI) submit(w http.ResponseWriter, r *http.Request) {
	var req clientRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	device, ok := deviceOf(w, req)
	if !ok {
		return
	}
	c.sentGallery(w, r, func(q *dbgen.Queries, row dbgen.Gallery, now time.Time) (any, error) {
		if row.Status != statusSubmitted {
			// After any save in flight, and before the next: the count sent
			// is the count kept.
			if err := q.LockGalleryPicks(r.Context(), row.ID); err != nil {
				return nil, err
			}
			picks, err := q.CountPicks(r.Context(), row.ID)
			if err != nil {
				return nil, err
			}
			if picks == 0 {
				return nil, errConflict(msgNothingPicked)
			}
			sent, err := q.SubmitGallery(r.Context(), dbgen.SubmitGalleryParams{ID: row.ID, DeviceID: device})
			switch {
			case errors.Is(err, pgx.ErrNoRows):
				// Another phone sent it, or the studio closed it, first.
				if row, err = q.GetGallery(r.Context(), row.ID); err != nil {
					return nil, err
				}
			case err != nil:
				return nil, err
			default:
				row = sent
				c.logger.InfoContext(r.Context(), "selection submitted", "gallery_id", row.ID.String(), "picks", picks)
				on, err := c.emailOn(r.Context(), q)
				if err != nil {
					return nil, err
				}
				if on {
					job := selectionSentJob{GalleryID: row.ID.String(), Picks: picks}
					if err := jobs.Enqueue(r.Context(), q, jobSelectionSentEmail, job, jobs.Options{}); err != nil {
						return nil, err
					}
				}
			}
		}
		v, err := c.view(r, q, row, true, device, now)
		return &v, err
	})
}
