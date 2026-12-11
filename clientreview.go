package chuno

import (
	"cmp"
	"context"
	"net/http"
	"slices"
	"strconv"
	"time"

	"github.com/fateh999/chuno/internal/db/dbgen"
	"github.com/fateh999/chuno/internal/storage"
)

// reviewPage is how many photos one review request carries.
const reviewPage = 120

// reviewPhoto is one photo in the review grid, with what full screen needs.
type reviewPhoto struct {
	swipePhoto
	FunctionID string `json:"functionId"`
	// Thumb is the 400 px copy, for the grid.
	Thumb string `json:"thumb"`
}

type reviewResponse struct {
	Photos []reviewPhoto `json:"photos"`
	// Total is how many photos match the filter.
	Total int `json:"total"`
	// Next is the offset of the next page, 0 when this is the last.
	Next  int   `json:"next"`
	Picks int64 `json:"picks"`
	Maybe int64 `json:"maybe"`
}

// reviewFilters maps the grid's filters to statuses; "all" is every photo.
var reviewFilters = map[string]string{"picked": pickPicked, "maybe": pickMaybe, "all": ""}

// hdURL signs the 3000 px copy when the gallery has full-quality view on
// and the copy exists, else "".
func hdURL(ctx context.Context, bucket *storage.Bucket, g dbgen.Gallery, key *string, now time.Time) (string, error) {
	if !g.FullQuality || key == nil {
		return "", nil
	}
	return bucket.PresignGet(ctx, *key, now)
}

// GET /api/client/{token}/review?filter=picked|maybe|all&offset=<n>: a page
// of the review grid, by function and then filename, with the counts for
// the filters.
func (c *clientAPI) review(w http.ResponseWriter, r *http.Request) {
	status, ok := reviewFilters[r.URL.Query().Get("filter")]
	if !ok {
		status = pickPicked
	}
	offset, err := strconv.Atoi(r.URL.Query().Get("offset"))
	if err != nil || offset < 0 {
		offset = 0
	}
	c.openGallery(w, r, func(q *dbgen.Queries, row dbgen.Gallery, now time.Time) (any, error) {
		rows, err := q.ReviewPhotos(r.Context(), dbgen.ReviewPhotosParams{GalleryID: row.ID, Status: status})
		if err != nil {
			return nil, err
		}
		bucket, ok, err := c.galleryBucket(w, r, q, row)
		if !ok {
			return nil, err
		}
		slices.SortFunc(rows, func(a, b dbgen.ReviewPhotosRow) int {
			return cmp.Or(cmp.Compare(a.FunctionPosition, b.FunctionPosition), naturalCompare(a.Filename, b.Filename))
		})
		resp := reviewResponse{Photos: []reviewPhoto{}, Total: len(rows)}
		if resp.Picks, err = q.CountPicks(r.Context(), row.ID); err != nil {
			return nil, err
		}
		if resp.Maybe, err = q.CountMaybe(r.Context(), row.ID); err != nil {
			return nil, err
		}
		end := min(offset+reviewPage, len(rows))
		if end < len(rows) {
			resp.Next = end
		}
		for _, p := range rows[min(offset, end):end] {
			thumb, err := bucket.PresignGet(r.Context(), p.Key400, now)
			if err != nil {
				return nil, err
			}
			full, err := bucket.PresignGet(r.Context(), p.Key1600, now)
			if err != nil {
				return nil, err
			}
			hd, err := hdURL(r.Context(), bucket, row, p.Key3000, now)
			if err != nil {
				return nil, err
			}
			pw, ph := copySize(int(p.Width), int(p.Height), sizeSwipe)
			resp.Photos = append(resp.Photos, reviewPhoto{
				swipePhoto: swipePhoto{
					ID: p.ID.String(), Filename: p.Filename, Status: p.Status, HDURL: hd,
					clientPhoto: clientPhoto{URL: full, Width: pw, Height: ph},
				},
				FunctionID: p.FunctionID.String(), Thumb: thumb,
			})
		}
		return resp, nil
	})
}
