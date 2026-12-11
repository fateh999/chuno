package chuno

import (
	"cmp"
	"errors"
	"fmt"
	"net/http"
	"path"
	"slices"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/fateh999/chuno/internal/db/dbgen"
)

// What a gallery lets the family download, as stored.
const (
	downloadsOff   = "off"
	downloadsPicks = "picks" // the picked photos only
	downloadsAll   = "all"
)

// Messages for downloads.
const (
	msgDownloadsOff = "This gallery doesn't allow downloads."
	msgNotPicked    = "Only selected photos can be downloaded from this gallery."
)

// singleDownloadValidity is how long a single photo's download link works: it's
// made for one tap.
const singleDownloadValidity = 5 * time.Minute

// downloadFile is one clean photo to save: the sharpest copy there is,
// 3000 px when it was made, else 1600 px. Files never carry a watermark.
type downloadFile struct {
	ID string `json:"id"`
	// Name is the file's name, with the copy's own extension. In the zip it
	// sits in a folder named after its function.
	Name     string `json:"name"`
	Function string `json:"function"`
	URL      string `json:"url"`
	Bytes    int64  `json:"bytes"`
}

type downloadsResponse struct {
	Files []downloadFile `json:"files"`
	// Bytes is the files' total size, for the progress bar.
	Bytes int64 `json:"bytes"`
}

// sharpest is a photo's best clean copy: its key and size.
func sharpest(key1600 string, bytes1600 int64, key3000 *string, bytes3000 *int64) (string, int64) {
	if key3000 != nil && bytes3000 != nil {
		return *key3000, *bytes3000
	}
	return key1600, bytes1600
}

// downloadName is the saved file's name: the original's name with the
// copy's extension, "DSC_0001.JPG" as "DSC_0001.webp".
func downloadName(filename, format string) string {
	ext := ".webp"
	if format == "jpeg" {
		ext = ".jpg"
	}
	base := strings.TrimSuffix(filename, path.Ext(filename))
	if base == "" {
		base = "photo"
	}
	return base + ext
}

// uniqueNames makes names unique within each function, as files in one
// folder must be: a second "DSC_0001.webp" becomes "DSC_0001 (2).webp".
func uniqueNames(files []downloadFile) {
	seen := map[string]int{}
	for i := range files {
		f := &files[i]
		key := strings.ToLower(f.Function + "/" + f.Name)
		seen[key]++
		if n := seen[key]; n > 1 {
			ext := path.Ext(f.Name)
			f.Name = fmt.Sprintf("%s (%d)%s", strings.TrimSuffix(f.Name, ext), n, ext)
		}
	}
}

// errForbidden answers 403 with its text: the gallery doesn't allow this.
type errForbidden string

func (e errForbidden) Error() string { return string(e) }

// downloadsAllowed refuses downloads the gallery doesn't allow.
func downloadsAllowed(row dbgen.Gallery) error {
	switch row.Downloads {
	case downloadsPicks, downloadsAll:
		return nil
	case downloadsOff:
	}
	return errForbidden(msgDownloadsOff)
}

// GET /api/client/{token}/downloads: links to every photo the family may
// download, for the zip the phone builds itself. Picks only, or all photos,
// as the gallery allows.
func (c *clientAPI) downloads(w http.ResponseWriter, r *http.Request) {
	c.sentGallery(w, r, func(q *dbgen.Queries, row dbgen.Gallery, now time.Time) (any, error) {
		if err := downloadsAllowed(row); err != nil {
			return nil, err
		}
		rows, err := q.DownloadPhotos(r.Context(), dbgen.DownloadPhotosParams{GalleryID: row.ID, PicksOnly: row.Downloads == downloadsPicks})
		if err != nil {
			return nil, err
		}
		bucket, ok, err := c.galleryBucket(w, r, q, row)
		if !ok {
			return nil, err
		}
		slices.SortFunc(rows, func(a, b dbgen.DownloadPhotosRow) int {
			return cmp.Or(cmp.Compare(a.Position, b.Position), strings.Compare(a.Function, b.Function), naturalCompare(a.Filename, b.Filename))
		})
		resp := downloadsResponse{Files: make([]downloadFile, 0, len(rows))}
		for _, p := range rows {
			key, size := sharpest(p.Key1600, p.Bytes1600, p.Key3000, p.Bytes3000)
			// The same links as for viewing, so they stay the same for hours
			// and a retry can reuse them.
			u, err := bucket.PresignGet(r.Context(), key, now)
			if err != nil {
				return nil, err
			}
			resp.Files = append(resp.Files, downloadFile{ID: p.ID.String(), Name: downloadName(p.Filename, p.Format), Function: p.Function, URL: u, Bytes: size})
			resp.Bytes += size
		}
		uniqueNames(resp.Files)
		return resp, nil
	})
}

// GET /api/client/{token}/downloads/{photo}: a link that saves one photo,
// from full screen. With picks-only downloads, the photo must be picked.
func (c *clientAPI) download(w http.ResponseWriter, r *http.Request) {
	photo, err := uuidOf(chi.URLParam(r, "photo"))
	if err != nil {
		writeJSON(w, http.StatusNotFound, apiError{Error: msgNotFound})
		return
	}
	c.sentGallery(w, r, func(q *dbgen.Queries, row dbgen.Gallery, now time.Time) (any, error) {
		if err := downloadsAllowed(row); err != nil {
			return nil, err
		}
		p, err := q.DownloadPhoto(r.Context(), dbgen.DownloadPhotoParams{PhotoID: photo, GalleryID: row.ID})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, errNoGallery
		}
		if err != nil {
			return nil, err
		}
		if row.Downloads == downloadsPicks && p.Status != pickPicked {
			return nil, errForbidden(msgNotPicked)
		}
		bucket, ok, err := c.galleryBucket(w, r, q, row)
		if !ok {
			return nil, err
		}
		key, size := sharpest(p.Key1600, p.Bytes1600, p.Key3000, p.Bytes3000)
		name := downloadName(p.Filename, p.Format)
		u, err := bucket.PresignDownload(r.Context(), key, name, "image/"+p.Format, now, singleDownloadValidity)
		if err != nil {
			return nil, err
		}
		return downloadFile{ID: p.ID.String(), Name: name, URL: u, Bytes: size}, nil
	})
}
