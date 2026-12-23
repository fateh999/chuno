package chuno

import (
	"crypto/rand"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/db/dbgen"
	"github.com/fateh999/chuno/internal/email"
	"github.com/fateh999/chuno/internal/jobs"
)

// Messages on the New gallery form.
const (
	msgGalleryName     = "Enter the couple or gallery name."
	msgGalleryNameLong = "Keep the name under 100 characters."
	msgEventType       = "Pick an event."
	msgEventDate       = "Pick the event date."
	msgAlbumLimit      = "Enter a number from 1 to 10,000."
	msgExpiryDays      = "Enter a number of days from 1 to %d."
	msgDownloads       = "Pick what the family can download."
	// Why a new gallery can't be made right now.
	msgGalleryConnectStorage = "Connect storage before making a gallery."
	msgGalleryAskOwner       = "Storage isn't connected yet. Ask the studio owner to connect it."
	msgGalleryNoStorage      = "Storage isn't set up for this install yet."
	msgGalleryLimit          = "This studio can have %d open galleries at a time. Close one to make a new gallery."
)

// Limits on the New gallery form.
const (
	maxGalleryName = 100
	maxAlbumLimit  = 10000
	maxExpiryDays  = 365
)

// Event types, as stored.
var eventTypes = []string{"wedding", "engagement", "pre_wedding", "other"}

// Gallery statuses, as stored. Sharing (#13) moves a draft to shared and
// sets first_shared_at; submitting (#21) moves it to submitted; closing or
// deleting (#14) moves it to closed.
const (
	statusDraft     = "draft"
	statusShared    = "shared"
	statusSubmitted = "submitted"
	statusClosed    = "closed"
)

// Gallery states on the dashboard, worked out from the status, the first
// share, the expiry and the picks. Each has its own chip.
const (
	stateDraft      = "draft"       // Draft · Not shared yet
	stateNotStarted = "not_started" // shared, no picks yet
	stateInProgress = "in_progress" // shared, some picks
	stateSubmitted  = "submitted"
	stateExpired    = "expired" // shared, the link ran out before a submit
	stateClosed     = "closed"
)

// expiresAt is when a shared gallery's link stops working: expiryDays after
// the first share. Nil before the first share.
func expiresAt(firstShared *time.Time, expiryDays int) *time.Time {
	if firstShared == nil {
		return nil
	}
	t := firstShared.AddDate(0, 0, expiryDays)
	return &t
}

// galleryState is the dashboard state of a gallery at time now.
func galleryState(status string, firstShared *time.Time, expiryDays int, picks int64, now time.Time) string {
	switch status {
	case statusClosed:
		return stateClosed
	case statusSubmitted:
		return stateSubmitted
	}
	exp := expiresAt(firstShared, expiryDays)
	switch {
	case status == statusDraft || exp == nil:
		return stateDraft
	case !now.Before(*exp):
		return stateExpired
	case picks > 0:
		return stateInProgress
	}
	return stateNotStarted
}

// galleriesAPI serves the dashboard and the New gallery form.
type galleriesAPI struct {
	*storageAPI
	// queue runs the jobs the routes enqueue; nil in tests that run none.
	queue *jobs.Queue
	// mail sends notifications; nil when email is off.
	mail *email.Sender
}

func (g *galleriesAPI) routes(r chi.Router) {
	r.Group(func(r chi.Router) {
		// Everyone on the team sees the galleries: Uploaders upload to them.
		r.Use(g.requirePermission(auth.PermPhotosUpload))
		r.Get("/api/galleries", g.list)
		r.Get("/api/galleries/{id}", g.get)
	})
	r.With(g.requirePermission(auth.PermGalleriesManage)).Post("/api/galleries", g.create)
}

type gallery struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	EventType  string `json:"eventType"`
	EventDate  string `json:"eventDate"` // YYYY-MM-DD
	AlbumLimit int    `json:"albumLimit"`
	ExpiryDays int    `json:"expiryDays"`
	// FirstSharedAt and ExpiresAt are nil until a link is shared.
	FirstSharedAt *time.Time `json:"firstSharedAt"`
	ExpiresAt     *time.Time `json:"expiresAt"`
	PIN           bool       `json:"pin"`
	AllowMaybe    bool       `json:"allowMaybe"`
	Watermark     bool       `json:"watermark"`
	FullQuality   bool       `json:"fullQuality"`
	Downloads     string     `json:"downloads"`
	Status        string     `json:"status"`
	// State is the dashboard state (galleryState).
	State  string `json:"state"`
	Photos int64  `json:"photos"`
	Picks  int64  `json:"picks"`
	// Uploading is true while photos are being uploaded to the gallery.
	Uploading bool `json:"uploading"`
	// SubmittedAt is when the family sent the selection, nil until then.
	SubmittedAt *time.Time `json:"submittedAt"`
	// New is true for a sent selection no one on the team has opened yet.
	New bool `json:"new"`
	// PhotosRemovedAt is when the cleanup (#29) removed the photos from the
	// bucket, nil while they are there. The photo rows and picks stay, but
	// there are no files to show or download.
	PhotosRemovedAt *time.Time `json:"photosRemovedAt"`
	CreatedAt       time.Time  `json:"createdAt"`
}

func toGallery(g dbgen.Gallery, photos, picks int64, now time.Time) gallery {
	var shared *time.Time
	if g.FirstSharedAt.Valid {
		shared = &g.FirstSharedAt.Time
	}
	days := int(g.ExpiryDays)
	var submittedAt *time.Time
	if g.Status == statusSubmitted && g.SubmittedAt.Valid {
		submittedAt = &g.SubmittedAt.Time
	}
	var removedAt *time.Time
	if g.PhotosRemovedAt.Valid {
		removedAt = &g.PhotosRemovedAt.Time
	}
	return gallery{
		ID: g.ID.String(), Name: g.Name, EventType: g.EventType, EventDate: g.EventDate.Time.Format(time.DateOnly),
		AlbumLimit: int(g.AlbumLimit), ExpiryDays: days, FirstSharedAt: shared, ExpiresAt: expiresAt(shared, days),
		PIN: g.PinEnabled, AllowMaybe: g.AllowMaybe, Watermark: g.Watermark, FullQuality: g.FullQuality, Downloads: g.Downloads,
		Status: g.Status, State: galleryState(g.Status, shared, days, picks, now),
		Photos: photos, Picks: picks, CreatedAt: g.CreatedAt.Time,
		Uploading:   g.LastUploadAt.Valid && now.Sub(g.LastUploadAt.Time) < uploadingFor,
		SubmittedAt: submittedAt, New: submittedAt != nil && (!g.SubmissionSeenAt.Valid || g.SubmissionSeenAt.Time.Before(*submittedAt)),
		PhotosRemovedAt: removedAt,
	}
}

// galleryCounts are the dashboard's header numbers.
type galleryCounts struct {
	// Active galleries count towards MAX_ACTIVE_GALLERIES: all but closed.
	Active int `json:"active"`
	// Waiting on clients: shared, not submitted, not expired.
	Waiting int `json:"waiting"`
	// Ready for album: submitted.
	Ready int `json:"ready"`
}

func countGalleries(list []gallery) galleryCounts {
	var c galleryCounts
	for _, g := range list {
		if g.State != stateClosed {
			c.Active++
		}
		switch g.State {
		case stateNotStarted, stateInProgress:
			c.Waiting++
		case stateSubmitted:
			c.Ready++
		}
	}
	return c
}

type galleriesResponse struct {
	Galleries []gallery     `json:"galleries"`
	Counts    galleryCounts `json:"counts"`
	Usage     storageUsage  `json:"usage"`
	// LimitGB is the storage limit, 0 for none.
	LimitGB int `json:"limitGB"`
	// MaxExpiryDays is the longest a new link can be set to work.
	MaxExpiryDays int `json:"maxExpiryDays"`
	// Blocked says why a new gallery can't be made now; empty when it can.
	Blocked          string `json:"blocked"`
	StorageConnected bool   `json:"storageConnected"`
}

// GET /api/galleries: the dashboard.
func (g *galleriesAPI) list(w http.ResponseWriter, r *http.Request) {
	limits, err := g.limits(r)
	if err != nil {
		g.serverError(w, r, err)
		return
	}
	resp := galleriesResponse{Galleries: []gallery{}, LimitGB: limits.MaxStorageGB, MaxExpiryDays: limits.expiryDays()}
	now := time.Now()
	err = g.storageTx(r, func(q *dbgen.Queries) error {
		rows, err := q.ListGalleries(r.Context())
		if err != nil {
			return err
		}
		resp.Galleries = resp.Galleries[:0]
		for _, row := range rows {
			resp.Galleries = append(resp.Galleries, toGallery(row.Gallery, row.Photos, row.Picks, now))
		}
		u, err := q.StorageUsage(r.Context())
		if err != nil {
			return err
		}
		resp.Usage = storageUsage{Bytes: u.Bytes, Photos: u.Photos, Galleries: u.Galleries}
		var cur *dbgen.StorageConfig
		resp.Blocked, cur, err = g.canCreate(r, q, limits)
		resp.StorageConnected = cur != nil
		return err
	})
	if err != nil {
		g.serverError(w, r, err)
		return
	}
	resp.Counts = countGalleries(resp.Galleries)
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, resp)
}

// canCreate says why a new gallery can't be made now ("" when it can), and
// the current storage (nil when none is connected).
func (g *galleriesAPI) canCreate(r *http.Request, q *dbgen.Queries, limits Limits) (string, *dbgen.StorageConfig, error) {
	cur, err := g.current(r, q)
	if err != nil {
		return "", nil, err
	}
	if cur == nil {
		u := userOf(r)
		switch {
		case !g.cfg.StorageSettingsEditable:
			return msgGalleryNoStorage, nil, nil
		case u != nil && auth.Can(u.Role, auth.PermStorageManage):
			return msgGalleryConnectStorage, nil, nil
		}
		return msgGalleryAskOwner, nil, nil
	}
	if limits.MaxActiveGalleries > 0 {
		n, err := q.CountActiveGalleries(r.Context())
		if err != nil {
			return "", nil, err
		}
		if n >= int64(limits.MaxActiveGalleries) {
			return fmt.Sprintf(msgGalleryLimit, limits.MaxActiveGalleries), cur, nil
		}
	}
	return "", cur, nil
}

type galleryRequest struct {
	Name        string `json:"name"`
	EventType   string `json:"eventType"`
	EventDate   string `json:"eventDate"`
	AlbumLimit  int    `json:"albumLimit"`
	ExpiryDays  int    `json:"expiryDays"`
	PIN         bool   `json:"pin"`
	Watermark   bool   `json:"watermark"`
	FullQuality bool   `json:"fullQuality"`
	Downloads   string `json:"downloads"`
}

// expiryDays is the longest a link can be set to work.
func (l Limits) expiryDays() int {
	if l.MaxLinkExpiryDays > 0 {
		return min(l.MaxLinkExpiryDays, maxExpiryDays)
	}
	return maxExpiryDays
}

// check tidies the request and returns the first bad field and its message.
func (req *galleryRequest) check(limits Limits) (date time.Time, field, msg string) {
	req.Name = strings.TrimSpace(req.Name)
	switch {
	case req.Name == "":
		return date, "name", msgGalleryName
	case utf8.RuneCountInString(req.Name) > maxGalleryName:
		return date, "name", msgGalleryNameLong
	}
	ok := false
	for _, t := range eventTypes {
		ok = ok || t == req.EventType
	}
	if !ok {
		return date, "eventType", msgEventType
	}
	date, err := time.Parse(time.DateOnly, req.EventDate)
	if err != nil || date.Year() < 1900 || date.Year() > 2200 {
		return date, "eventDate", msgEventDate
	}
	if req.AlbumLimit < 1 || req.AlbumLimit > maxAlbumLimit {
		return date, "albumLimit", msgAlbumLimit
	}
	if req.ExpiryDays < 1 || req.ExpiryDays > limits.expiryDays() {
		return date, "expiryDays", fmt.Sprintf(msgExpiryDays, limits.expiryDays())
	}
	if req.Downloads == "" {
		req.Downloads = "off"
	}
	if req.Downloads != "off" && req.Downloads != "picks" && req.Downloads != "all" {
		return date, "downloads", msgDownloads
	}
	return date, "", ""
}

// newPIN is a random 4-digit PIN for the client link.
func newPIN() string {
	n, _ := rand.Int(rand.Reader, big.NewInt(10000)) // crypto/rand never fails
	return fmt.Sprintf("%04d", n.Int64())
}

// pinFor is a new gallery's PIN: one when the PIN is on, so a gallery with
// the PIN on always has a code.
func pinFor(on bool) *string {
	if !on {
		return nil
	}
	p := newPIN()
	return &p
}

// errBlocked stops a creation for a reason the user can act on.
type errBlocked string

func (e errBlocked) Error() string { return string(e) }

// POST /api/galleries makes a draft gallery on the current storage.
func (g *galleriesAPI) create(w http.ResponseWriter, r *http.Request) {
	var req galleryRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	limits, err := g.limits(r)
	if err != nil {
		g.serverError(w, r, err)
		return
	}
	date, field, msg := req.check(limits)
	if msg != "" {
		writeJSON(w, http.StatusBadRequest, apiError{msg, field})
		return
	}
	user := userOf(r)
	var created dbgen.Gallery
	err = g.storageTx(r, func(q *dbgen.Queries) error {
		// Hold the lock to the end, so the limit count stays true.
		if err := q.LockGalleries(r.Context()); err != nil {
			return err
		}
		blocked, cur, err := g.canCreate(r, q, limits)
		if err != nil {
			return err
		}
		if blocked != "" {
			return errBlocked(blocked)
		}
		createdBy, err := uuidOf(user.ID)
		if err != nil {
			return err
		}
		created, err = q.CreateGallery(r.Context(), dbgen.CreateGalleryParams{
			Name: req.Name, EventType: req.EventType, EventDate: pgtype.Date{Time: date, Valid: true},
			AlbumLimit: int32(req.AlbumLimit), ExpiryDays: int32(req.ExpiryDays), //nolint:gosec // G115: checked above
			PinEnabled: req.PIN, Watermark: req.Watermark, FullQuality: req.FullQuality, Downloads: req.Downloads,
			StorageConfigID: cur.ID, CreatedBy: createdBy, Pin: pinFor(req.PIN),
		})
		return err
	})
	var blocked errBlocked
	switch {
	case errors.As(err, &blocked):
		writeJSON(w, http.StatusConflict, apiError{Error: string(blocked)})
	case err != nil:
		g.serverError(w, r, err)
	default:
		g.logger.InfoContext(r.Context(), "gallery created", "gallery_id", created.ID.String(), "user_id", user.ID)
		writeJSON(w, http.StatusCreated, toGallery(created, 0, 0, time.Now()))
	}
}
