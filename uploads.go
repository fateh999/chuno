package chuno

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/db/dbgen"
	"github.com/fateh999/chuno/internal/storage"
)

// Messages on the Uploading page. None of them may mention roles: every role
// uploads.
const (
	msgUploadClosed      = "This gallery is closed, so photos can't be added."
	msgUploadPausedOwner = "Uploads are paused: this gallery's storage isn't working. Check Settings → Storage, then drop the folder again."
	msgUploadPaused      = "Uploads are paused: this gallery's storage isn't working. Ask the studio owner to check it, then drop the folder again."
	msgUploadFull        = "This would go over the studio's %d GB storage limit. Remove photos you no longer need, then try again."
	msgUploadBad         = "The upload went wrong. Reload the page and try again."
	msgUploadFunction    = "Folder names must be 1 to 100 characters."
)

// Upload limits. The browser sends photos in batches; a batch of links or of
// registrations stays well under maxUploadBody.
const (
	maxUploadBatch = 25
	maxUploadBody  = 64 << 10
	maxFunction    = 100
	maxFilename    = 255
	// maxPhotoBytes is far more than three WebP copies of any photo.
	maxPhotoBytes = 200 << 20
	maxDimension  = 100_000
	// uploadingFor is how long the dashboard says "uploading" after the last
	// links were handed out. The browser asks for links every few seconds.
	uploadingFor = 2 * time.Minute
)

// Copy sizes: the long edge in px. CLAUDE.md, Photo sizes.
const (
	sizeGrid  = 400
	sizeSwipe = 1600
	sizeFull  = 3000
)

// Copy formats and their content types. WebP is preferred; browsers that
// can't encode it (Safari) make JPEG.
var photoFormats = map[string]string{"webp": "image/webp", "jpeg": "image/jpeg"}

// photoSizes are the copies a gallery's photos must have.
func photoSizes(fullQuality bool) []int {
	if fullQuality {
		return []int{sizeGrid, sizeSwipe, sizeFull}
	}
	return []int{sizeGrid, sizeSwipe}
}

// photoKey is where a copy lives in the bucket, under the storage prefix:
// galleries/<gallery>/<photo>/<size>.<ext>. A gallery's files share one
// folder, so removing a gallery is removing that folder.
func photoKey(galleryID, photoID string, size int, format string) string {
	ext := "webp"
	if format == "jpeg" {
		ext = "jpg"
	}
	return fmt.Sprintf("galleries/%s/%s/%d.%s", galleryID, photoID, size, ext)
}

// newPhotoID is a random UUID (v4).
func newPhotoID() pgtype.UUID {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return pgtype.UUID{Bytes: b, Valid: true}
}

// overLimit says whether adding bytes to used goes over a limit in GB (0: no
// limit).
func overLimit(used, adding int64, limitGB int) bool {
	return limitGB > 0 && used+adding > int64(limitGB)*1e9
}

// tidyFunction tidies a function name and checks it.
func tidyFunction(name string) (string, bool) {
	name = strings.Join(strings.Fields(name), " ")
	return name, name != "" && utf8.RuneCountInString(name) <= maxFunction
}

func (g *galleriesAPI) uploadRoutes(r chi.Router) {
	r.Group(func(r chi.Router) {
		r.Use(g.requirePermission(auth.PermPhotosUpload))
		r.Get("/api/galleries/{id}/upload", g.uploadStatus)
		r.Post("/api/galleries/{id}/upload-links", g.uploadLinks)
		r.Post("/api/galleries/{id}/photos", g.registerPhotos)
	})
}

// uploadTarget is a gallery that can take photos now, with its bucket.
type uploadTarget struct {
	gallery dbgen.Gallery
	bucket  *storage.Bucket
	// blocked says why photos can't be added now; empty when they can.
	blocked string
}

// target loads the gallery and checks that photos can go to its own storage
// (not the current storage: a gallery keeps the bucket it was made with).
func (g *galleriesAPI) target(r *http.Request, q *dbgen.Queries, id pgtype.UUID) (uploadTarget, error) {
	var t uploadTarget
	var err error
	t.gallery, err = q.GetGallery(r.Context(), id)
	if err != nil {
		return t, err
	}
	if t.gallery.Status == statusClosed {
		t.blocked = msgUploadClosed
		return t, nil
	}
	if photosRemoved(t.gallery) {
		t.blocked = msgUploadRemoved
		return t, nil
	}
	sc, err := q.GetStorageConfig(r.Context(), t.gallery.StorageConfigID)
	if err != nil {
		return t, err
	}
	if sc.Failure == "" {
		t.bucket, err = g.bucketFor(&sc)
		if err != nil {
			g.logger.WarnContext(r.Context(), "gallery storage unusable", "gallery_id", t.gallery.ID.String(), "err", err)
		}
	}
	if t.bucket == nil {
		t.blocked = msgUploadPaused
		if u := userOf(r); u != nil && auth.Can(u.Role, auth.PermStorageManage) {
			t.blocked = msgUploadPausedOwner
		}
	}
	return t, nil
}

type uploadFunction struct {
	Name   string `json:"name"`
	Photos int64  `json:"photos"`
}

// uploadedPhoto is a photo already in the gallery, as a new upload matches
// it: by function, filename and original size.
type uploadedPhoto struct {
	Function string `json:"function"`
	Filename string `json:"filename"`
	Bytes    int64  `json:"bytes"`
}

type uploadStatusResponse struct {
	Gallery   gallery          `json:"gallery"`
	Functions []uploadFunction `json:"functions"`
	// Uploaded are the photos a new upload skips.
	Uploaded []uploadedPhoto `json:"uploaded"`
	// Sizes are the copies to make, by long edge.
	Sizes []int `json:"sizes"`
	// UsedBytes is the studio's storage in use; LimitGB is 0 for no limit.
	UsedBytes int64 `json:"usedBytes"`
	LimitGB   int   `json:"limitGB"`
	// Blocked says why photos can't be added now; empty when they can.
	Blocked string `json:"blocked"`
}

// GET /api/galleries/{id}/upload: what the Uploading page needs to start.
func (g *galleriesAPI) uploadStatus(w http.ResponseWriter, r *http.Request) {
	id, ok := galleryID(w, r)
	if !ok {
		return
	}
	limits, err := g.limits(r)
	if err != nil {
		g.serverError(w, r, err)
		return
	}
	resp := uploadStatusResponse{Functions: []uploadFunction{}, Uploaded: []uploadedPhoto{}, LimitGB: limits.MaxStorageGB}
	err = g.db.Tx(r, func(q *dbgen.Queries) error {
		t, err := g.target(r, q, id)
		if err != nil {
			return err
		}
		resp.Blocked = t.blocked
		resp.Sizes = photoSizes(t.gallery.FullQuality)
		fns, err := q.GalleryFunctions(r.Context(), id)
		if err != nil {
			return err
		}
		var photos int64
		for _, f := range fns {
			resp.Functions = append(resp.Functions, uploadFunction{Name: f.Name, Photos: f.Photos})
			photos += f.Photos
		}
		resp.Gallery = toGallery(t.gallery, photos, 0, time.Now())
		up, err := q.UploadedPhotos(r.Context(), id)
		if err != nil {
			return err
		}
		for _, p := range up {
			resp.Uploaded = append(resp.Uploaded, uploadedPhoto{Function: p.Function, Filename: p.Filename, Bytes: p.OriginalBytes})
		}
		u, err := q.StorageUsage(r.Context())
		resp.UsedBytes = u.Bytes
		return err
	})
	if !g.uploadError(w, r, err) {
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, http.StatusOK, resp)
	}
}

type linkPhoto struct {
	// ID is set when the browser asks again for a photo it was given links
	// for before (they expired, or the tab closed), so its copies land in the
	// same place. A taken id gets a new one.
	ID     string `json:"id,omitempty"`
	Format string `json:"format"`
	Sizes  []int  `json:"sizes"`
	// Bytes is the total size of the photo's copies.
	Bytes int64 `json:"bytes"`
}

type linkRequest struct {
	Photos []linkPhoto `json:"photos"`
}

type photoLinks struct {
	ID string `json:"id"`
	// URLs are the signed PUT links by size. The browser must send the
	// format's content type.
	URLs map[int]string `json:"urls"`
}

// POST /api/galleries/{id}/upload-links hands out signed PUT links for a
// batch of resized photos, after checking the gallery's storage and the
// storage limit. The photo bytes go straight to the bucket.
func (g *galleriesAPI) uploadLinks(w http.ResponseWriter, r *http.Request) {
	id, ok := galleryID(w, r)
	if !ok {
		return
	}
	var req linkRequest
	if !decodeUpload(w, r, &req) {
		return
	}
	limits, err := g.limits(r)
	if err != nil {
		g.serverError(w, r, err)
		return
	}
	var t uploadTarget
	var ids []string
	err = g.db.Tx(r, func(q *dbgen.Queries) error {
		t, err = g.target(r, q, id)
		if err != nil || t.blocked != "" {
			return err
		}
		want := photoSizes(t.gallery.FullQuality)
		var adding int64
		ids = make([]string, len(req.Photos))
		seen := map[string]bool{}
		for i, p := range req.Photos {
			if photoFormats[p.Format] == "" || !slices.Equal(p.Sizes, want) || p.Bytes <= 0 || p.Bytes > maxPhotoBytes {
				return errBadUpload
			}
			adding += p.Bytes
			ids[i] = newPhotoID().String()
			if p.ID == "" {
				continue
			}
			pid, err := uuidOf(p.ID)
			if err != nil || seen[pid.String()] {
				return errBadUpload
			}
			seen[pid.String()] = true
			taken, err := q.PhotoExists(r.Context(), pid)
			if err != nil {
				return err
			}
			if !taken {
				ids[i] = pid.String()
			}
		}
		// Usage adds up every stored photo, so it's read only when there is a
		// limit to check.
		if limits.MaxStorageGB > 0 {
			u, err := q.StorageUsage(r.Context())
			if err != nil {
				return err
			}
			if overLimit(u.Bytes, adding, limits.MaxStorageGB) {
				t.blocked = fmt.Sprintf(msgUploadFull, limits.MaxStorageGB)
				return nil
			}
		}
		return q.MarkUploading(r.Context(), id)
	})
	if g.uploadError(w, r, err) {
		return
	}
	if t.blocked != "" {
		writeJSON(w, http.StatusConflict, apiError{Error: t.blocked})
		return
	}
	out := make([]photoLinks, 0, len(req.Photos))
	now := time.Now()
	for i, p := range req.Photos {
		pid := ids[i]
		links := photoLinks{ID: pid, URLs: map[int]string{}}
		for _, size := range p.Sizes {
			u, err := t.bucket.PresignPut(r.Context(), photoKey(t.gallery.ID.String(), pid, size, p.Format), photoFormats[p.Format], now)
			if err != nil {
				g.serverError(w, r, err)
				return
			}
			links.URLs[size] = u
		}
		out = append(out, links)
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"photos": out})
}

type photoRegistration struct {
	ID       string `json:"id"`
	Function string `json:"function"`
	Filename string `json:"filename"`
	Width    int    `json:"width"`
	Height   int    `json:"height"`
	Format   string `json:"format"`
	// Bytes are each copy's size, by long edge.
	Bytes map[int]int64 `json:"bytes"`
	// OriginalBytes is the original file's size; 0 from pages older than it.
	OriginalBytes int64 `json:"originalBytes"`
}

// check tidies a registration and turns it into a row for gallery g.
func (p *photoRegistration) check(g dbgen.Gallery) (dbgen.InsertPhotoParams, error) {
	var row dbgen.InsertPhotoParams
	var err error
	if row.ID, err = uuidOf(p.ID); err != nil {
		return row, errBadUpload
	}
	p.Filename = strings.TrimSpace(p.Filename)
	if p.Filename == "" || len(p.Filename) > maxFilename || !utf8.ValidString(p.Filename) ||
		p.Width <= 0 || p.Height <= 0 || p.Width > maxDimension || p.Height > maxDimension || photoFormats[p.Format] == "" {
		return row, errBadUpload
	}
	var ok bool
	if p.Function, ok = tidyFunction(p.Function); !ok {
		return row, errBlocked(msgUploadFunction)
	}
	sizes := photoSizes(g.FullQuality)
	if len(p.Bytes) != len(sizes) {
		return row, errBadUpload
	}
	var total int64
	for _, s := range sizes {
		b := p.Bytes[s]
		if b <= 0 {
			return row, errBadUpload
		}
		total += b
	}
	if total > maxPhotoBytes || p.OriginalBytes < 0 {
		return row, errBadUpload
	}
	if p.OriginalBytes > 0 {
		row.OriginalBytes = &p.OriginalBytes
	}
	gid, pid := g.ID.String(), row.ID.String()
	row.GalleryID, row.Filename, row.Format = g.ID, p.Filename, p.Format
	row.Width, row.Height = int32(p.Width), int32(p.Height) //nolint:gosec // G115: checked above
	row.Key400, row.Bytes400 = photoKey(gid, pid, sizeGrid, p.Format), p.Bytes[sizeGrid]
	row.Key1600, row.Bytes1600 = photoKey(gid, pid, sizeSwipe, p.Format), p.Bytes[sizeSwipe]
	if g.FullQuality {
		k, b := photoKey(gid, pid, sizeFull, p.Format), p.Bytes[sizeFull]
		row.Key3000, row.Bytes3000 = &k, &b
	}
	return row, nil
}

type registerRequest struct {
	Photos []photoRegistration `json:"photos"`
	// Last is set on the last batch of an upload: the dashboard stops saying
	// "uploading".
	Last bool `json:"last"`
}

type registerResponse struct {
	// Added is how many photos were new; repeats are not counted.
	Added int64 `json:"added"`
	// Photos is the gallery's photo count afterwards.
	Photos int64 `json:"photos"`
}

// POST /api/galleries/{id}/photos records photos whose copies the browser
// has uploaded. Registering a photo again changes nothing.
func (g *galleriesAPI) registerPhotos(w http.ResponseWriter, r *http.Request) {
	id, ok := galleryID(w, r)
	if !ok {
		return
	}
	var req registerRequest
	if !decodeUpload(w, r, &req) {
		return
	}
	user, err := uuidOf(userOf(r).ID)
	if err != nil {
		g.serverError(w, r, err)
		return
	}
	var resp registerResponse
	err = g.db.Tx(r, func(q *dbgen.Queries) error {
		gal, err := q.GetGallery(r.Context(), id)
		if err != nil {
			return err
		}
		if gal.Status == statusClosed {
			return errBlocked(msgUploadClosed)
		}
		if photosRemoved(gal) {
			return errBlocked(msgUploadRemoved)
		}
		functions := map[string]pgtype.UUID{}
		for i := range req.Photos {
			row, err := req.Photos[i].check(gal)
			if err != nil {
				return err
			}
			fn := req.Photos[i].Function
			if _, ok := functions[fn]; !ok {
				if functions[fn], err = q.UpsertGalleryFunction(r.Context(), dbgen.UpsertGalleryFunctionParams{GalleryID: id, Name: fn}); err != nil {
					return err
				}
			}
			row.FunctionID, row.CreatedBy = functions[fn], user
			n, err := q.InsertPhoto(r.Context(), row)
			if err != nil {
				return err
			}
			resp.Added += n
		}
		if req.Last {
			if err := q.MarkUploadDone(r.Context(), id); err != nil {
				return err
			}
		}
		resp.Photos, err = q.CountGalleryPhotos(r.Context(), id)
		return err
	})
	if !g.uploadError(w, r, err) {
		writeJSON(w, http.StatusOK, resp)
	}
}

// errBadUpload is a request our own page never sends.
var errBadUpload = errors.New("bad upload request")

// uploadError answers for err and reports whether there was one.
func (g *galleriesAPI) uploadError(w http.ResponseWriter, r *http.Request, err error) bool {
	var blocked errBlocked
	switch {
	case err == nil:
		return false
	case errors.Is(err, pgx.ErrNoRows):
		writeJSON(w, http.StatusNotFound, apiError{Error: msgNotFound})
	case errors.Is(err, errBadUpload):
		writeJSON(w, http.StatusBadRequest, apiError{Error: msgUploadBad})
	case errors.As(err, &blocked):
		writeJSON(w, http.StatusConflict, apiError{Error: string(blocked)})
	default:
		g.serverError(w, r, err)
	}
	return true
}

// galleryID reads the {id} in the path, answering 404 when it isn't one.
func galleryID(w http.ResponseWriter, r *http.Request) (pgtype.UUID, bool) {
	id, err := uuidOf(chi.URLParam(r, "id"))
	if err != nil {
		writeJSON(w, http.StatusNotFound, apiError{Error: msgNotFound})
	}
	return id, err == nil
}

// uploadBatch is a request body holding a batch of photos.
type uploadBatch interface{ size() int }

func (l *linkRequest) size() int     { return len(l.Photos) }
func (r *registerRequest) size() int { return len(r.Photos) }

// decodeUpload is decodeJSON with room for a batch, which must not be empty
// or bigger than maxUploadBatch.
func decodeUpload(w http.ResponseWriter, r *http.Request, v uploadBatch) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxUploadBody)
	if err := json.NewDecoder(r.Body).Decode(v); err != nil || v.size() == 0 || v.size() > maxUploadBatch {
		writeJSON(w, http.StatusBadRequest, apiError{Error: msgUploadBad})
		return false
	}
	return true
}
