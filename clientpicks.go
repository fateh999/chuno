package chuno

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/fateh999/chuno/internal/db/dbgen"
)

// Photo statuses in the family's selection.
const (
	pickPicked  = "picked"
	pickMaybe   = "maybe"
	pickSkipped = "skipped"
	// unseen: not swiped yet, or swiped and undone.
	pickUnseen = "unseen"
)

// Messages for picks.
const (
	msgBadPick   = "That change can't be saved. Reload the page and try again."
	msgNoMaybe   = "Maybe is turned off for this gallery."
	msgPicksShut = "Selections for this gallery are closed."
)

// swipePage is how many photos GET …/photos returns at a time: enough to
// swipe for a while, few enough to sign quickly.
const swipePage = 100

// maxPickChanges caps one POST …/picks. A phone sends what it has saved up;
// more waits for the next request.
const maxPickChanges = 200

// maxPicksBody fits maxPickChanges changes.
const maxPicksBody = 64 << 10

// maxActiveSeconds caps the time one POST …/picks can add, so a phone's
// clock can't inflate the photographer's stats.
const maxActiveSeconds = 15 * 60

// swipePhoto is one photo to swipe: its 1600 px copy and its status.
type swipePhoto struct {
	ID       string `json:"id"`
	Filename string `json:"filename"`
	clientPhoto
	Status string `json:"status"`
}

type swipePhotosResponse struct {
	Photos []swipePhoto `json:"photos"`
	Total  int          `json:"total"`
	// Next is the offset of the next page, 0 when this is the last.
	Next int `json:"next"`
}

// openGallery runs fn on the link's gallery when this phone may swipe it:
// the link is open and, when it has a PIN, the phone entered it.
func (c *clientAPI) openGallery(w http.ResponseWriter, r *http.Request, fn func(q *dbgen.Queries, row dbgen.Gallery, now time.Time) (any, error)) {
	c.withGallery(w, r, func(q *dbgen.Queries, row dbgen.Gallery, now time.Time) (any, error) {
		switch clientState(row, c.unlocked(r, row, now), now) {
		case clientPIN:
			return nil, errLocked
		case clientExpired, clientClosed:
			return nil, errConflict(msgPicksShut)
		}
		return fn(q, row, now)
	})
}

// GET /api/client/{token}/photos?function=<id>&offset=<n>: a page of one
// function's photos to swipe, in natural filename order.
func (c *clientAPI) swipePhotos(w http.ResponseWriter, r *http.Request) {
	fn, err := uuidOf(r.URL.Query().Get("function"))
	if err != nil {
		writeJSON(w, http.StatusNotFound, apiError{Error: msgNotFound})
		return
	}
	offset, err := strconv.Atoi(r.URL.Query().Get("offset"))
	if err != nil || offset < 0 {
		offset = 0
	}
	c.openGallery(w, r, func(q *dbgen.Queries, row dbgen.Gallery, now time.Time) (any, error) {
		rows, err := q.SwipePhotos(r.Context(), dbgen.SwipePhotosParams{GalleryID: row.ID, FunctionID: fn})
		if err != nil {
			return nil, err
		}
		sc, err := q.GetStorageConfig(r.Context(), row.StorageConfigID)
		if err != nil {
			return nil, err
		}
		bucket, err := c.bucketFor(&sc)
		if err != nil {
			c.logger.WarnContext(r.Context(), "gallery storage unusable", "gallery_id", row.ID.String(), "err", err)
			writeJSON(w, http.StatusServiceUnavailable, apiError{Error: msgPhotosNoBucket})
			return nil, errHandled
		}
		slices.SortFunc(rows, func(a, b dbgen.SwipePhotosRow) int { return naturalCompare(a.Filename, b.Filename) })
		resp := swipePhotosResponse{Photos: []swipePhoto{}, Total: len(rows)}
		end := min(offset+swipePage, len(rows))
		if end < len(rows) {
			resp.Next = end
		}
		for _, p := range rows[min(offset, end):end] {
			u, err := bucket.PresignGet(r.Context(), p.Key1600, now)
			if err != nil {
				return nil, err
			}
			pw, ph := copySize(int(p.Width), int(p.Height), sizeSwipe)
			resp.Photos = append(resp.Photos, swipePhoto{
				ID: p.ID.String(), Filename: p.Filename, Status: p.Status,
				clientPhoto: clientPhoto{URL: u, Width: pw, Height: ph},
			})
		}
		return resp, nil
	})
}

// pickChange is one swipe or undo, as the phone made it.
type pickChange struct {
	PhotoID string `json:"photoId"`
	Status  string `json:"status"`
	// At is when the phone made the change. Missing means now.
	At *time.Time `json:"at"`
}

type picksRequest struct {
	DeviceID string       `json:"deviceId"`
	Changes  []pickChange `json:"changes"`
	// Seconds the page was open and in front since the last request.
	Seconds int `json:"seconds"`
}

// picksResponse is the selection after the changes.
type picksResponse struct {
	// Picks is the selection's size over every phone.
	Picks int64 `json:"picks"`
	// Seen is how many photos of each function were swiped, by function id.
	Seen map[string]int64 `json:"seen"`
}

// check returns why the changes can't be saved, or "".
func (req *picksRequest) check(allowMaybe bool) string {
	if len(req.Changes) > maxPickChanges {
		return msgBadPick
	}
	for _, ch := range req.Changes {
		switch ch.Status {
		case pickPicked, pickSkipped, pickUnseen:
		case pickMaybe:
			if !allowMaybe {
				return msgNoMaybe
			}
		default:
			return msgBadPick
		}
		if _, err := uuidOf(ch.PhotoID); err != nil {
			return msgBadPick
		}
	}
	return ""
}

// POST /api/client/{token}/picks {deviceId, changes, seconds}: saves the
// phone's swipes and undos. The newest change to a photo wins, whichever
// phone made it. Answers with the selection's size.
func (c *clientAPI) savePicks(w http.ResponseWriter, r *http.Request) {
	var req picksRequest
	if !decodeJSONMax(w, r, &req, maxPicksBody) {
		return
	}
	device, ok := deviceOf(w, clientRequest{DeviceID: req.DeviceID})
	if !ok {
		return
	}
	c.openGallery(w, r, func(q *dbgen.Queries, row dbgen.Gallery, now time.Time) (any, error) {
		if msg := req.check(row.AllowMaybe); msg != "" {
			writeJSON(w, http.StatusBadRequest, apiError{Error: msg})
			return nil, errHandled
		}
		for _, ch := range req.Changes {
			photo, _ := uuidOf(ch.PhotoID)
			// A phone's clock can run ahead: never date a change later than now.
			at := now
			if ch.At != nil && ch.At.Before(now) {
				at = *ch.At
			}
			if _, err := q.SetPick(r.Context(), dbgen.SetPickParams{
				Status: ch.Status, SetAt: pgtype.Timestamptz{Time: at, Valid: true}, DeviceID: device, PhotoID: photo, GalleryID: row.ID,
			}); err != nil {
				return nil, err
			}
			if ch.Status != pickUnseen {
				if err := q.AddPhotoView(r.Context(), dbgen.AddPhotoViewParams{DeviceID: device, PhotoID: photo, GalleryID: row.ID}); err != nil {
					return nil, err
				}
			}
		}
		if s := min(max(req.Seconds, 0), maxActiveSeconds); s > 0 {
			if err := q.AddActiveSeconds(r.Context(), dbgen.AddActiveSecondsParams{Seconds: int32(s), GalleryID: row.ID, DeviceID: device}); err != nil { //nolint:gosec // G115: capped above
				return nil, err
			}
		}
		return selection(r.Context(), q, row.ID)
	})
}

// selection is a gallery's picks count and how far each function was seen.
func selection(ctx context.Context, q *dbgen.Queries, gallery pgtype.UUID) (picksResponse, error) {
	resp := picksResponse{Seen: map[string]int64{}}
	var err error
	if resp.Picks, err = q.CountPicks(ctx, gallery); err != nil {
		return resp, err
	}
	seen, err := q.FunctionsSeen(ctx, gallery)
	if errors.Is(err, pgx.ErrNoRows) {
		return resp, nil
	}
	for _, s := range seen {
		resp.Seen[s.FunctionID.String()] = s.Seen
	}
	return resp, err
}
