package chuno

import (
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/db/dbgen"
	"github.com/fateh999/chuno/internal/storage"
)

// Messages on the gallery page.
const (
	msgGalleryClosed  = "This gallery is closed."
	msgShareNoPhotos  = "Add photos before sharing the link."
	msgPhotosNoBucket = "Photos can't be shown: this gallery's storage isn't working."
)

// photosPage is how many thumbnails GET /api/galleries/{id}/photos returns
// at a time.
const photosPage = 120

// clientLinkPath is where the family opens a gallery: /s/<link token>.
const clientLinkPath = "/s/"

func (g *galleriesAPI) pageRoutes(r chi.Router) {
	// Everyone on the team sees a gallery's photos: Uploaders upload to it.
	r.With(g.requirePermission(auth.PermPhotosUpload)).Get("/api/galleries/{id}/photos", g.photos)
	r.With(g.requirePermission(auth.PermExportsRead)).Get("/api/galleries/{id}/export.csv", g.export)
	r.With(g.requirePermission(auth.PermExportsRead)).Get("/api/galleries/{id}/export.json", g.exportJSON)
	r.Group(func(r chi.Router) {
		r.Use(g.requirePermission(auth.PermGalleriesManage))
		r.Post("/api/galleries/{id}/share", g.share)
		r.Post("/api/galleries/{id}/extend", g.extend)
		r.Post("/api/galleries/{id}/reopen", g.reopen)
		r.Get("/api/galleries/{id}/preview", g.preview)
	})
}

// GET /api/galleries/{id}/preview: "Preview as client". Sends the browser to
// the client link with a preview token that works for an hour, so the studio
// sees exactly what the family sees. Nothing it does there is saved.
func (g *galleriesAPI) preview(w http.ResponseWriter, r *http.Request) {
	id, ok := galleryID(w, r)
	if !ok {
		return
	}
	err := g.db.Tx(r, func(q *dbgen.Queries) error {
		_, err := q.GetGallery(r.Context(), id)
		return err
	})
	if err != nil {
		g.writePage(w, r, galleryPage{}, err)
		return
	}
	token := auth.NewPreviewTokens(g.cfg.SecretKey).Make(id.Bytes, time.Now().Add(auth.PreviewLifetime))
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, clientLinkPath+token, http.StatusSeeOther)
}

type galleryFunction struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Photos int64  `json:"photos"`
}

// galleryPage is GET /api/galleries/{id}: a gallery with its functions and
// its client link.
type galleryPage struct {
	gallery
	Functions []galleryFunction `json:"functions"`
	// Link is the client link, "" for people who can't share it.
	Link string `json:"link"`
	// PINCode is the link's PIN, shown in plain text in the settings; ""
	// for people who can't manage the gallery, or when there is none.
	PINCode string `json:"pinCode"`
	// Devices is how many phones have opened the link.
	Devices int64 `json:"devices"`
	// Submission is the sent selection, nil until the family sends it.
	Submission *gallerySubmission `json:"submission"`
	// Progress is how far the family has got, while the link is shared and
	// they haven't sent their picks. Nil otherwise.
	Progress *galleryProgress `json:"progress"`
}

// latestPicks is how many of the newest picks the submitted card shows.
const latestPicks = 8

// latestProgressPicks is how many the card shows while the family picks:
// two rows of 8.
const latestProgressPicks = 16

// galleryProgress is the gallery page's Selection card while the family
// picks. The picks themselves are the gallery's Picks.
type galleryProgress struct {
	// Maybe is how many photos are in Maybe.
	Maybe int64 `json:"maybe"`
	// Seen is how many photos any phone swiped.
	Seen int64 `json:"seen"`
	// LastActivityAt is when a phone on the link was last heard from, nil
	// before any opened it.
	LastActivityAt *time.Time `json:"lastActivityAt"`
	// Latest are the newest picks' thumbnails, as in gallerySubmission.
	Latest []thumbnail `json:"latest"`
}

// gallerySubmission is the gallery page's Selection card once the family
// sent their picks.
type gallerySubmission struct {
	// Seconds is the time every phone spent picking.
	Seconds int64 `json:"seconds"`
	// Latest are the newest picks' thumbnails. Empty when the gallery's
	// storage can't be used. Once the photos are removed they carry the
	// filenames only, with no URL.
	Latest []thumbnail `json:"latest"`
}

// clientLink is the family's link to a gallery.
func (g *galleriesAPI) clientLink(token string) string {
	return g.cfg.BaseURL.String() + clientLinkPath + token
}

// page loads what the gallery page shows for row.
func (g *galleriesAPI) page(r *http.Request, q *dbgen.Queries, row dbgen.Gallery) (galleryPage, error) {
	fns, err := q.GalleryFunctions(r.Context(), row.ID)
	if err != nil {
		return galleryPage{}, err
	}
	p := galleryPage{Functions: []galleryFunction{}}
	var photos int64
	for _, f := range fns {
		p.Functions = append(p.Functions, galleryFunction{ID: f.ID.String(), Name: f.Name, Photos: f.Photos})
		photos += f.Photos
	}
	picks, err := q.CountPicks(r.Context(), row.ID)
	if err != nil {
		return galleryPage{}, err
	}
	now := time.Now()
	p.gallery = toGallery(row, photos, picks, now)
	if p.Devices, err = q.CountClientDevices(r.Context(), row.ID); err != nil {
		return galleryPage{}, err
	}
	switch {
	case p.SubmittedAt != nil:
		if p.Submission, err = g.submission(r, q, row, now); err != nil {
			return galleryPage{}, err
		}
	case p.State == stateNotStarted || p.State == stateInProgress:
		if p.Progress, err = g.progress(r, q, row, now); err != nil {
			return galleryPage{}, err
		}
	}
	if u := userOf(r); u != nil && auth.Can(u.Role, auth.PermGalleriesManage) {
		p.Link = g.clientLink(row.LinkToken)
		if row.Pin != nil {
			p.PINCode = *row.Pin
		}
	}
	return p, nil
}

// GET /api/galleries/{id}
func (g *galleriesAPI) get(w http.ResponseWriter, r *http.Request) {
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
		if p, err = g.page(r, q, row); err != nil {
			return err
		}
		// Opening the page is seeing the sent selection: it's no longer New
		// on the dashboard. This answer still says New, for the page to show.
		return q.SeeSubmission(r.Context(), id)
	})
	g.writePage(w, r, p, err)
}

// submission loads the submitted card for row.
func (g *galleriesAPI) submission(r *http.Request, q *dbgen.Queries, row dbgen.Gallery, now time.Time) (*gallerySubmission, error) {
	st, err := q.SubmissionStats(r.Context(), row.ID)
	if err != nil {
		return nil, err
	}
	latest, err := g.latestThumbnails(r, q, row, latestPicks, now)
	if err != nil {
		return nil, err
	}
	return &gallerySubmission{Seconds: st.Seconds, Latest: latest}, nil
}

// progress loads the Selection card for row while the family picks.
func (g *galleriesAPI) progress(r *http.Request, q *dbgen.Queries, row dbgen.Gallery, now time.Time) (*galleryProgress, error) {
	st, err := q.SelectionProgress(r.Context(), row.ID)
	if err != nil {
		return nil, err
	}
	p := &galleryProgress{Maybe: st.Maybe, Seen: st.Seen}
	if st.LastActivity.Valid {
		t := st.LastActivity.Time.UTC()
		p.LastActivityAt = &t
	}
	if p.Latest, err = g.latestThumbnails(r, q, row, latestProgressPicks, now); err != nil {
		return nil, err
	}
	return p, nil
}

// latestThumbnails are row's count newest picks. Empty when the gallery's
// storage can't be used; filenames only, with no URL, once the photos are
// removed.
func (g *galleriesAPI) latestThumbnails(r *http.Request, q *dbgen.Queries, row dbgen.Gallery, count int32, now time.Time) ([]thumbnail, error) {
	out := []thumbnail{}
	if photosRemoved(row) {
		rows, err := q.LatestPicks(r.Context(), dbgen.LatestPicksParams{GalleryID: row.ID, Count: count})
		for _, p := range rows {
			out = append(out, thumbnail{ID: p.ID.String(), Filename: p.Filename})
		}
		return out, err
	}
	sc, err := q.GetStorageConfig(r.Context(), row.StorageConfigID)
	if err != nil {
		return nil, err
	}
	bucket, err := g.bucketFor(&sc)
	if err != nil {
		g.logger.WarnContext(r.Context(), "gallery storage unusable", "gallery_id", row.ID.String(), "err", err)
		return out, nil
	}
	rows, err := q.LatestPicks(r.Context(), dbgen.LatestPicksParams{GalleryID: row.ID, Count: count})
	if err != nil {
		return nil, err
	}
	for _, p := range rows {
		u, err := bucket.PresignGet(r.Context(), p.Key400, now)
		if err != nil {
			return nil, err
		}
		w, h := copySize(int(p.Width), int(p.Height), sizeGrid)
		out = append(out, thumbnail{ID: p.ID.String(), Filename: p.Filename, URL: u, Width: w, Height: h})
	}
	return out, nil
}

// errConflict refuses a change for a reason the user can act on.
type errConflict string

func (e errConflict) Error() string { return string(e) }

// errInvalid refuses a change for a bad field.
type errInvalid struct{ field, msg string }

func (e errInvalid) Error() string { return e.field + ": " + e.msg }

// change runs fn on an open gallery and answers with its page.
func (g *galleriesAPI) change(w http.ResponseWriter, r *http.Request, fn func(q *dbgen.Queries, row dbgen.Gallery) (dbgen.Gallery, error)) {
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
		if row.Status == statusClosed {
			return errConflict(msgGalleryClosed)
		}
		// Sharing, extending or reopening would send the family to a
		// gallery with nothing to show.
		if photosRemoved(row) {
			return errConflict(msgPhotosRemoved)
		}
		if row, err = fn(q, row); err != nil {
			return err
		}
		p, err = g.page(r, q, row)
		return err
	})
	g.writePage(w, r, p, err)
}

func (g *galleriesAPI) writePage(w http.ResponseWriter, r *http.Request, p galleryPage, err error) {
	var conflict errConflict
	var invalid errInvalid
	switch {
	case errors.As(err, &invalid):
		writeJSON(w, http.StatusBadRequest, apiError{invalid.msg, invalid.field})
	case errors.Is(err, pgx.ErrNoRows):
		writeJSON(w, http.StatusNotFound, apiError{Error: msgNotFound})
	case errors.As(err, &conflict):
		writeJSON(w, http.StatusConflict, apiError{Error: string(conflict)})
	case err != nil:
		g.serverError(w, r, err)
	default:
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, http.StatusOK, p)
	}
}

// POST /api/galleries/{id}/share: the link was copied or sent. The first
// share starts the expiry clock and moves the gallery out of Draft.
func (g *galleriesAPI) share(w http.ResponseWriter, r *http.Request) {
	g.change(w, r, func(q *dbgen.Queries, row dbgen.Gallery) (dbgen.Gallery, error) {
		n, err := q.CountGalleryPhotos(r.Context(), row.ID)
		if err != nil {
			return row, err
		}
		if n == 0 {
			return row, errConflict(msgShareNoPhotos)
		}
		shared, err := q.ShareGallery(r.Context(), row.ID)
		if err == nil && !row.FirstSharedAt.Valid {
			g.logger.InfoContext(r.Context(), "gallery shared", "gallery_id", row.ID.String(), "user_id", userOf(r).ID)
		}
		return shared, err
	})
}

// POST /api/galleries/{id}/extend: 7 more days on the link. With a limit on
// links, they can't take it further ahead than that.
func (g *galleriesAPI) extend(w http.ResponseWriter, r *http.Request) {
	limits, err := g.limits(r)
	if err != nil {
		g.serverError(w, r, err)
		return
	}
	g.change(w, r, func(q *dbgen.Queries, row dbgen.Gallery) (dbgen.Gallery, error) {
		row, err := q.ExtendGallery(r.Context(), row.ID)
		if err != nil || limits.MaxLinkExpiryDays == 0 {
			return row, err
		}
		from := time.Now()
		if !row.FirstSharedAt.Valid { // counted from the first share
			row.FirstSharedAt.Time = from
		}
		if expiresAt(&row.FirstSharedAt.Time, int(row.ExpiryDays)).After(from.AddDate(0, 0, limits.expiryDays())) {
			return row, errConflict(fmt.Sprintf(msgExtendMax, limits.expiryDays()))
		}
		return row, nil
	})
}

// POST /api/galleries/{id}/reopen: the family can change their sent
// selection again. Picks are kept and the link gets 3 more days. Reopening
// a selection that isn't sent changes nothing.
func (g *galleriesAPI) reopen(w http.ResponseWriter, r *http.Request) {
	g.change(w, r, func(q *dbgen.Queries, row dbgen.Gallery) (dbgen.Gallery, error) {
		if row.Status != statusSubmitted {
			return row, nil
		}
		g.logger.InfoContext(r.Context(), "selection reopened", "gallery_id", row.ID.String(), "user_id", userOf(r).ID)
		return q.ReopenGallery(r.Context(), row.ID)
	})
}

type thumbnail struct {
	ID       string `json:"id"`
	Filename string `json:"filename"`
	// URL is a signed link to the 400 px copy, Width and Height its size.
	URL    string `json:"url"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

// photoCopy is one copy of a photo: a signed link and its size.
type photoCopy struct {
	URL    string `json:"url"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

// galleryPhoto is a photo in the gallery page's grid, with what the full
// screen view needs.
type galleryPhoto struct {
	thumbnail
	// Full is the 1600 px copy.
	Full photoCopy `json:"full"`
	// HDURL is a signed link to the 3000 px copy, when there is one.
	HDURL string `json:"hdUrl,omitempty"`
	// Status is the family's pick: picked, maybe, skipped or unseen.
	Status string `json:"status"`
}

type photosResponse struct {
	Photos []galleryPhoto `json:"photos"`
	Total  int            `json:"total"`
	// Next is the offset of the next page, 0 when this is the last.
	Next int `json:"next"`
}

// GET /api/galleries/{id}/photos?function=<id>&offset=<n>: a page of one
// function's photos, in natural filename order.
func (g *galleriesAPI) photos(w http.ResponseWriter, r *http.Request) {
	id, ok := galleryID(w, r)
	if !ok {
		return
	}
	fn, err := uuidOf(r.URL.Query().Get("function"))
	if err != nil {
		writeJSON(w, http.StatusNotFound, apiError{Error: msgNotFound})
		return
	}
	offset, err := strconv.Atoi(r.URL.Query().Get("offset"))
	if err != nil || offset < 0 {
		offset = 0
	}
	var rows []dbgen.FunctionPhotosRow
	var sc dbgen.StorageConfig
	err = g.db.Tx(r, func(q *dbgen.Queries) error {
		row, err := q.GetGallery(r.Context(), id)
		if err != nil {
			return err
		}
		if photosRemoved(row) {
			return errConflict(msgPhotosRemoved)
		}
		if sc, err = q.GetStorageConfig(r.Context(), row.StorageConfigID); err != nil {
			return err
		}
		rows, err = q.FunctionPhotos(r.Context(), dbgen.FunctionPhotosParams{GalleryID: id, FunctionID: fn})
		return err
	})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		writeJSON(w, http.StatusNotFound, apiError{Error: msgNotFound})
		return
	case errors.As(err, new(errConflict)):
		writeJSON(w, http.StatusConflict, apiError{Error: err.Error()})
		return
	case err != nil:
		g.serverError(w, r, err)
		return
	}
	bucket, err := g.bucketFor(&sc)
	if err != nil {
		g.logger.WarnContext(r.Context(), "gallery storage unusable", "gallery_id", id.String(), "err", err)
		writeJSON(w, http.StatusServiceUnavailable, apiError{Error: msgPhotosNoBucket})
		return
	}

	slices.SortFunc(rows, func(a, b dbgen.FunctionPhotosRow) int { return naturalCompare(a.Filename, b.Filename) })
	resp := photosResponse{Photos: []galleryPhoto{}, Total: len(rows)}
	end := min(offset+photosPage, len(rows))
	if end < len(rows) {
		resp.Next = end
	}
	now := time.Now()
	for _, p := range rows[min(offset, end):end] {
		photo, err := g.galleryPhoto(r, bucket, p, now)
		if err != nil {
			g.serverError(w, r, err)
			return
		}
		resp.Photos = append(resp.Photos, photo)
	}
	// The links change every signing window; don't let the browser keep the
	// list longer than one.
	w.Header().Set("Cache-Control", "private, max-age=600")
	writeJSON(w, http.StatusOK, resp)
}

// galleryPhoto signs p's copies. The photographer always gets the 3000 px
// copy when it exists, whatever the family is allowed to see.
func (g *galleriesAPI) galleryPhoto(r *http.Request, bucket *storage.Bucket, p dbgen.FunctionPhotosRow, now time.Time) (galleryPhoto, error) {
	grid, err := bucket.PresignGet(r.Context(), p.Key400, now)
	if err != nil {
		return galleryPhoto{}, err
	}
	full, err := bucket.PresignGet(r.Context(), p.Key1600, now)
	if err != nil {
		return galleryPhoto{}, err
	}
	hd := ""
	if p.Key3000 != nil {
		if hd, err = bucket.PresignGet(r.Context(), *p.Key3000, now); err != nil {
			return galleryPhoto{}, err
		}
	}
	tw, th := copySize(int(p.Width), int(p.Height), sizeGrid)
	fw, fh := copySize(int(p.Width), int(p.Height), sizeSwipe)
	return galleryPhoto{
		thumbnail: thumbnail{ID: p.ID.String(), Filename: p.Filename, URL: grid, Width: tw, Height: th},
		Full:      photoCopy{URL: full, Width: fw, Height: fh},
		HDURL:     hd,
		Status:    p.Status,
	}, nil
}

// copySize is the size of a photo's copy with its long edge at
// min(size, the original's long edge).
func copySize(width, height, size int) (int, int) {
	long := max(width, height)
	if long <= size {
		return width, height
	}
	return max(1, (width*size+long/2)/long), max(1, (height*size+long/2)/long)
}

// naturalCompare orders filenames the way people read them: case doesn't
// matter and runs of digits compare as numbers, so DSC_2 comes before
// DSC_10. Ties fall back to the plain bytes, so the order is total.
func naturalCompare(a, b string) int {
	ar, br := []rune(a), []rune(b)
	i, j := 0, 0
	for i < len(ar) && j < len(br) {
		if unicode.IsDigit(ar[i]) && unicode.IsDigit(br[j]) {
			si, sj := i, j
			for i < len(ar) && unicode.IsDigit(ar[i]) {
				i++
			}
			for j < len(br) && unicode.IsDigit(br[j]) {
				j++
			}
			// Compare the numbers without leading zeros: longer is bigger.
			na := strings.TrimLeft(string(ar[si:i]), "0")
			nb := strings.TrimLeft(string(br[sj:j]), "0")
			if c := len(na) - len(nb); c != 0 {
				return c
			}
			if c := strings.Compare(na, nb); c != 0 {
				return c
			}
			continue
		}
		ca, cb := unicode.ToLower(ar[i]), unicode.ToLower(br[j])
		if ca != cb {
			return int(ca) - int(cb)
		}
		i++
		j++
	}
	if c := (len(ar) - i) - (len(br) - j); c != 0 {
		return c
	}
	return strings.Compare(a, b)
}
