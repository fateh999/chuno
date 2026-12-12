package chuno

import (
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"math"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/db/dbgen"
)

// Messages on the client link's screens.
const (
	msgWrongPIN  = "That PIN isn't right. Try again."
	msgNeedPIN   = "Enter the PIN first."
	msgBadDevice = "Reload the page and try again."
)

// clientAPIPath is where a client link's API lives: /api/client/<token>.
// The PIN cookie's path is the link's own, so the browser sends it to that
// gallery only.
const clientAPIPath = "/api/client/"

// Client link states, from the phone's point of view.
const (
	clientOpen    = "open"    // photos can be shown
	clientPIN     = "pin"     // the gallery asks for a PIN this phone hasn't entered
	clientExpired = "expired" // the link ran out; picks are kept
	clientClosed  = "closed"  // the studio closed selections
	// The family sent the selection. It can be viewed, not changed, until
	// the studio reopens it.
	clientSubmitted = "submitted"
)

// clientAPI serves the family's phones. They have no account: the link token
// is the key, and a PIN cookie when the gallery asks for one.
type clientAPI struct {
	*galleriesAPI
	cookies *auth.ClientCookies
	// previews checks "Preview as client" tokens.
	previews *auth.PreviewTokens
	// PIN attempts per IP and per link.
	pinIP, pinLink *auth.Limiter
}

func newClientAPI(g *galleriesAPI) *clientAPI {
	return &clientAPI{
		galleriesAPI: g,
		cookies:      auth.NewClientCookies(g.cfg.SecretKey, g.cfg.TrustedProxy),
		previews:     auth.NewPreviewTokens(g.cfg.SecretKey),
		pinIP:        auth.NewLimiter(auth.PINAttemptsPerIP, auth.PINWindow),
		pinLink:      auth.NewLimiter(auth.PINAttemptsPerLink, auth.PINWindow),
	}
}

func (c *clientAPI) routes(r chi.Router) {
	r.Route(clientAPIPath+"{token}", func(r chi.Router) {
		r.Use(noStore)
		r.Post("/open", c.open)
		r.With(noPreview).Post("/pin", c.pin)
		r.With(noPreview).Post("/start", c.start)
		r.Get("/photos", c.swipePhotos)
		r.Get("/picks", c.syncPicks)
		r.Get("/review", c.review)
		r.With(noPreview).Post("/picks", c.savePicks)
		r.With(noPreview).Post("/submit", c.submit)
		r.Get("/downloads", c.downloads)
		r.Get("/downloads/{photo}", c.download)
	})
}

// noStore keeps client answers out of caches and their link out of Referer
// headers.
func noStore(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		next.ServeHTTP(w, r)
	})
}

// clientPhoto is a signed link to a photo's copy and that copy's size.
type clientPhoto struct {
	URL    string `json:"url"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

// clientFunction is one function's progress on this link.
type clientFunction struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Photos int64  `json:"photos"`
	// Seen is how many of its photos the family has swiped.
	Seen int64 `json:"seen"`
}

// clientView is what a phone may know about a gallery. Before the PIN (and
// on expired or closed links) it holds only the name, the album limit and
// the expiry: nothing about the photos.
type clientView struct {
	State      string `json:"state"`
	Name       string `json:"name"`
	EventType  string `json:"eventType"`
	AlbumLimit int    `json:"albumLimit"`
	// ExpiresAt is nil before the link is first shared.
	ExpiresAt *time.Time `json:"expiresAt"`
	// DaysLeft rounds up: 0 once expired, nil before the first share.
	DaysLeft *int `json:"daysLeft"`
	// Picks is the shared selection's size, over every phone. Nil when the
	// phone hasn't entered the PIN.
	Picks *int64 `json:"picks,omitempty"`
	// PhotosRemovedAt is when the cleanup (#29) removed the photos: there
	// are none to show or download. Nil while they are there.
	PhotosRemovedAt *time.Time `json:"photosRemovedAt,omitempty"`

	// Only when State is open.
	Watermark  bool             `json:"watermark,omitempty"`
	AllowMaybe bool             `json:"allowMaybe,omitempty"`
	Photos     int64            `json:"photos,omitempty"`
	Cover      *clientPhoto     `json:"cover,omitempty"`
	Functions  []clientFunction `json:"functions,omitempty"`
	// Returning is true when this phone started selecting on an earlier
	// visit: it gets Welcome back.
	Returning bool `json:"returning,omitempty"`

	// Preview is true for "Preview as client": the phone shows a banner and
	// saves nothing.
	Preview bool `json:"preview,omitempty"`

	// Only when State is submitted.
	Submission *clientSubmission `json:"submission,omitempty"`

	// Downloads is what the family may download: picks or all. Only when
	// State is open or submitted, and the photos are still there.
	Downloads string `json:"downloads,omitempty"`
}

// clientSubmission is the sent selection, for Selection sent and Your
// family already submitted.
type clientSubmission struct {
	At time.Time `json:"at"`
	// ByThisPhone is true for the phone that sent it.
	ByThisPhone bool  `json:"byThisPhone"`
	Seen        int64 `json:"seen"`
	// Seconds is the time every phone spent picking.
	Seconds int64 `json:"seconds"`
}

type clientRequest struct {
	DeviceID string `json:"deviceId"`
	PIN      string `json:"pin"`
}

// pinProtected reports whether the gallery asks for a PIN, and the PIN. The
// PIN is kept when it is turned off, so only pin_enabled counts. The
// database makes sure a gallery with it on has a PIN; without one, no PIN
// matches.
func pinProtected(row dbgen.Gallery) (string, bool) {
	if !row.PinEnabled {
		return "", false
	}
	if row.Pin == nil {
		return "", true
	}
	return *row.Pin, true
}

// msgPreview refuses a write from "Preview as client".
const msgPreview = "Preview: your swipes aren't saved."

// previewing reports whether the request comes from "Preview as client":
// the studio sees the family's screens, and nothing it does is saved or
// counted. withGallery has checked the token.
func previewing(r *http.Request) bool { return auth.IsPreview(chi.URLParam(r, "token")) }

// noPreview refuses the routes that write: a preview changes nothing.
func noPreview(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if previewing(r) {
			writeJSON(w, http.StatusForbidden, apiError{Error: msgPreview})
			return
		}
		next.ServeHTTP(w, r)
	})
}

// unlocked reports whether this phone may see the gallery's photos. A
// preview skips the PIN: the studio knows it.
func (c *clientAPI) unlocked(r *http.Request, row dbgen.Gallery, now time.Time) bool {
	if previewing(r) {
		return true
	}
	pin, ok := pinProtected(row)
	return !ok || c.cookies.Read(r, row.ID.Bytes, pin, now)
}

// clientState is the screen a phone sees for row.
func clientState(row dbgen.Gallery, unlocked bool, now time.Time) string {
	var shared *time.Time
	if row.FirstSharedAt.Valid {
		shared = &row.FirstSharedAt.Time
	}
	state := galleryState(row.Status, shared, int(row.ExpiryDays), 0, now)
	switch {
	case state == stateClosed:
		return clientClosed
	case state == stateExpired:
		return clientExpired
	case !unlocked:
		return clientPIN
	case state == stateSubmitted:
		return clientSubmitted
	}
	return clientOpen
}

// clockSkew is how far the database clock may run ahead of ours. First
// shares are stamped by Postgres, but "now" here is the server's clock.
const clockSkew = time.Minute

// daysLeft rounds up to whole days, 0 once expired. A link shared a moment
// ago still shows its full expiry, even if the database clock is a little ahead.
func daysLeft(expires, now time.Time) int {
	return max(0, int(math.Ceil((expires.Sub(now)-clockSkew).Hours()/24)))
}

// view builds what the phone sees. For open galleries it records the
// device, when one is given.
func (c *clientAPI) view(r *http.Request, q *dbgen.Queries, row dbgen.Gallery, unlocked bool, device pgtype.UUID, now time.Time) (clientView, error) {
	v := clientView{
		State: clientState(row, unlocked, now), Name: row.Name, EventType: row.EventType, AlbumLimit: int(row.AlbumLimit),
		// Every screen says it's a preview, the sent and expired ones too.
		Preview: previewing(r),
	}
	if row.PhotosRemovedAt.Valid {
		v.PhotosRemovedAt = &row.PhotosRemovedAt.Time
	}
	if row.FirstSharedAt.Valid {
		v.ExpiresAt = expiresAt(&row.FirstSharedAt.Time, int(row.ExpiryDays))
		days := daysLeft(*v.ExpiresAt, now)
		v.DaysLeft = &days
	}
	var sel picksResponse
	var err error
	if unlocked && v.State != clientClosed {
		if sel, err = selection(r.Context(), q, row.ID); err != nil {
			return v, err
		}
		v.Picks = &sel.Picks
	}
	if (v.State == clientOpen || v.State == clientSubmitted) && !row.PhotosRemovedAt.Valid && downloadsAllowed(row) == nil {
		v.Downloads = row.Downloads
	}
	if v.State == clientSubmitted {
		v.Submission, err = submission(r.Context(), q, row, device)
		return v, err
	}
	if v.State != clientOpen {
		return v, nil
	}
	v.Watermark, v.AllowMaybe = row.Watermark, row.AllowMaybe
	fns, err := q.GalleryFunctions(r.Context(), row.ID)
	if err != nil {
		return v, err
	}
	for _, f := range fns {
		id := f.ID.String()
		v.Functions = append(v.Functions, clientFunction{ID: id, Name: f.Name, Photos: f.Photos, Seen: sel.Seen[id]})
		v.Photos += f.Photos
	}
	if device.Valid && !v.Preview {
		if v.Returning, err = q.OpenClientDevice(r.Context(), dbgen.OpenClientDeviceParams{GalleryID: row.ID, DeviceID: device}); err != nil {
			return v, err
		}
	}
	v.Cover, err = c.cover(r, q, row, now)
	return v, err
}

// submission is the sent selection as device sees it.
func submission(ctx context.Context, q *dbgen.Queries, row dbgen.Gallery, device pgtype.UUID) (*clientSubmission, error) {
	st, err := q.SubmissionStats(ctx, row.ID)
	if err != nil {
		return nil, err
	}
	return &clientSubmission{
		At: row.SubmittedAt.Time, Seen: st.Seen, Seconds: st.Seconds,
		ByThisPhone: device.Valid && device == row.SubmittedDeviceID,
	}, nil
}

// cover signs the welcome photo's 1600 px link. A gallery whose storage
// can't be used gets no cover rather than no welcome.
func (c *clientAPI) cover(r *http.Request, q *dbgen.Queries, row dbgen.Gallery, now time.Time) (*clientPhoto, error) {
	if photosRemoved(row) {
		return nil, nil
	}
	p, err := q.GalleryCover(r.Context(), row.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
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
		return nil, nil
	}
	u, err := bucket.PresignGet(r.Context(), p.Key1600, now)
	if err != nil {
		return nil, err
	}
	w, h := copySize(int(p.Width), int(p.Height), sizeSwipe)
	return &clientPhoto{URL: u, Width: w, Height: h}, nil
}

// errNoGallery answers 404: an unknown link looks like any other.
var errNoGallery = errors.New("no gallery")

// errLocked answers 403: the phone needs the PIN first.
var errLocked = errors.New("locked")

// errWrongPIN answers 403 with msgWrongPIN.
var errWrongPIN = errors.New("wrong PIN")

// deviceOf reads the phone's device ID: a UUID it made and keeps.
func deviceOf(w http.ResponseWriter, req clientRequest) (pgtype.UUID, bool) {
	id, err := uuidOf(req.DeviceID)
	if err != nil || !id.Valid {
		writeJSON(w, http.StatusBadRequest, apiError{Error: msgBadDevice})
		return id, false
	}
	return id, true
}

// galleryOf is the gallery a client link token opens: a family's link, or a
// preview token that hasn't expired. A bad or expired preview is a link that
// doesn't exist.
func (c *clientAPI) galleryOf(r *http.Request, q *dbgen.Queries, token string, now time.Time) (dbgen.Gallery, error) {
	if !auth.IsPreview(token) {
		return q.GalleryByLinkToken(r.Context(), token)
	}
	id, ok := c.previews.Parse(token, now)
	if !ok {
		return dbgen.Gallery{}, pgx.ErrNoRows
	}
	return q.GetGallery(r.Context(), pgtype.UUID{Bytes: id, Valid: true})
}

// withGallery runs fn on the link's gallery in one transaction and answers
// with its view, or the error's status.
//
// fn's answer is written as JSON; a nil answer is 204 No Content.
func (c *clientAPI) withGallery(w http.ResponseWriter, r *http.Request, fn func(q *dbgen.Queries, row dbgen.Gallery, now time.Time) (any, error)) {
	token := chi.URLParam(r, "token")
	now := time.Now()
	var v any
	err := c.db.Tx(r, func(q *dbgen.Queries) error {
		row, err := c.galleryOf(r, q, token, now)
		if errors.Is(err, pgx.ErrNoRows) {
			return errNoGallery
		}
		if err != nil {
			return err
		}
		v, err = fn(q, row, now)
		return err
	})
	switch {
	case errors.Is(err, errHandled):
	case errors.Is(err, errNoGallery):
		writeJSON(w, http.StatusNotFound, apiError{Error: msgNotFound})
	case errors.Is(err, errLocked):
		writeJSON(w, http.StatusForbidden, apiError{Error: msgNeedPIN})
	case errors.Is(err, errWrongPIN):
		writeJSON(w, http.StatusForbidden, apiError{Error: msgWrongPIN, Field: "pin"})
	case errors.As(err, new(errConflict)):
		writeJSON(w, http.StatusConflict, apiError{Error: err.Error()})
	case errors.As(err, new(errForbidden)):
		writeJSON(w, http.StatusForbidden, apiError{Error: err.Error()})
	case err != nil:
		c.serverError(w, r, err)
	case v == nil:
		w.WriteHeader(http.StatusNoContent)
	default:
		writeJSON(w, http.StatusOK, v)
	}
}

// POST /api/client/{token}/open {deviceId}: the phone opened the link. Open
// galleries count the phone as a device.
func (c *clientAPI) open(w http.ResponseWriter, r *http.Request) {
	var req clientRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	device, ok := deviceOf(w, req)
	if !ok {
		return
	}
	c.withGallery(w, r, func(q *dbgen.Queries, row dbgen.Gallery, now time.Time) (any, error) {
		v, err := c.view(r, q, row, c.unlocked(r, row, now), device, now)
		return &v, err
	})
}

// POST /api/client/{token}/pin {deviceId, pin}: lets the phone in with the
// gallery's PIN. Attempts are limited per IP and per link.
func (c *clientAPI) pin(w http.ResponseWriter, r *http.Request) {
	var req clientRequest
	if !c.limitWith(c.pinIP, w, r) || !decodeJSON(w, r, &req) {
		return
	}
	device, ok := deviceOf(w, req)
	if !ok {
		return
	}
	token := chi.URLParam(r, "token")
	c.withGallery(w, r, func(q *dbgen.Queries, row dbgen.Gallery, now time.Time) (any, error) {
		pin, protected := pinProtected(row)
		if protected && clientState(row, false, now) == clientPIN {
			if !limitKey(c.pinLink, token, w) {
				return nil, errHandled
			}
			if pin == "" || subtle.ConstantTimeCompare([]byte(req.PIN), []byte(pin)) != 1 {
				return nil, errWrongPIN
			}
			c.pinIP.Reset(clientIPOf(r))
			c.cookies.Set(w, r, clientAPIPath+token, row.ID.Bytes, pin, now)
		}
		v, err := c.view(r, q, row, true, device, now)
		return &v, err
	})
}

// errHandled: the answer is already written.
var errHandled = errors.New("handled")

// POST /api/client/{token}/start {deviceId}: the phone pressed Start
// selecting, so it gets Welcome back next time.
func (c *clientAPI) start(w http.ResponseWriter, r *http.Request) {
	var req clientRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	device, ok := deviceOf(w, req)
	if !ok {
		return
	}
	c.withGallery(w, r, func(q *dbgen.Queries, row dbgen.Gallery, now time.Time) (any, error) {
		if st := clientState(row, c.unlocked(r, row, now), now); st != clientOpen {
			if st == clientPIN {
				return nil, errLocked
			}
			v, err := c.view(r, q, row, c.unlocked(r, row, now), pgtype.UUID{}, now)
			return &v, err
		}
		params := dbgen.OpenClientDeviceParams{GalleryID: row.ID, DeviceID: device}
		if _, err := q.OpenClientDevice(r.Context(), params); err != nil {
			return nil, err
		}
		_, err := q.StartClientDevice(r.Context(), dbgen.StartClientDeviceParams(params))
		return nil, err
	})
}

// limitKey counts an attempt for key and answers 429 when it is over the
// limit.
func limitKey(l *auth.Limiter, key string, w http.ResponseWriter) bool {
	ok, wait := l.Allow(key)
	if !ok {
		minutes := max(int(wait.Round(time.Minute)/time.Minute), 1)
		w.Header().Set("Retry-After", fmt.Sprint(int(wait.Seconds())+1))
		writeJSON(w, http.StatusTooManyRequests, apiError{Error: fmt.Sprintf(msgTooMany, minutes)})
	}
	return ok
}
