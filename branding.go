package chuno

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/branding"
	"github.com/fateh999/chuno/internal/db/dbgen"
	"github.com/fateh999/chuno/internal/storage"
)

// Messages on the Branding page.
const (
	msgBadColor       = "Enter a colour like #9C2B5C."
	msgBadWhatsApp    = "Enter the number with + and the country code, like +91 98765 43210."
	msgLogoType       = "Use a PNG or SVG file."
	msgLogoTooBig     = "Use a logo file under 1 MB."
	msgLogoUnsafe     = "This file can't be used. Use a PNG, or an SVG that is only a drawing (no scripts or links)."
	msgLogoMissing    = "The logo didn't finish uploading. Upload it again."
	msgLogoNoStorage  = "A logo is kept in your storage. Connect storage first."
	msgLogoStorageErr = "Can't reach your storage to check the logo. Try again."
)

// logoKeys are the keys POST /api/branding/logo hands out. Only these can be
// saved as the logo, so a save can't point at another file in the bucket.
var logoKeys = regexp.MustCompile(`^branding/logo-[0-9a-f]{16}\.(png|svg)$`)

var logoExt = map[string]string{branding.TypePNG: ".png", branding.TypeSVG: ".svg"}

// brandingAPI serves the Branding page (owner only) and the branding in
// GET /api/config (public).
type brandingAPI struct {
	*storageAPI
}

func (b *brandingAPI) routes(r chi.Router) {
	r.Group(func(r chi.Router) {
		r.Use(b.requirePermission(auth.PermBrandingManage))
		r.Get("/api/branding", b.get)
		r.Post("/api/branding", b.save)
		r.Post("/api/branding/logo", b.logoUpload)
	})
}

// brandingSettings is what the Branding page edits.
type brandingSettings struct {
	StudioName   string `json:"studioName"`
	PrimaryColor string `json:"primaryColor"`
	// LogoKey is the logo's key in the bucket: "" for none. To change the
	// logo, send a key from POST /api/branding/logo after uploading to it.
	LogoKey        string `json:"logoKey"`
	WhatsApp       string `json:"whatsapp"`
	ShowMadeWith   bool   `json:"showMadeWith"`
	DashboardTheme bool   `json:"dashboardTheme"`
}

type brandingResponse struct {
	brandingSettings
	LogoURL string `json:"logoUrl"`
	// LinkAddress is BASE_URL without the scheme. It is set on the server.
	LinkAddress string `json:"linkAddress"`
	// StorageReady: storage is connected, so a logo can be uploaded.
	StorageReady bool `json:"storageReady"`
}

// GET /api/branding
func (b *brandingAPI) get(w http.ResponseWriter, r *http.Request) {
	b.writeBranding(w, r)
}

func (b *brandingAPI) writeBranding(w http.ResponseWriter, r *http.Request) {
	var resp brandingResponse
	err := b.storageTx(r, func(q *dbgen.Queries) error {
		s, err := q.GetStudioSettings(r.Context())
		if err != nil {
			return err
		}
		resp.brandingSettings = brandingSettings{
			StudioName: s.Name, PrimaryColor: s.PrimaryColor, LogoKey: s.LogoKey, WhatsApp: s.Whatsapp,
			ShowMadeWith: s.ShowMadeWith, DashboardTheme: s.DashboardTheme,
		}
		resp.LogoURL = b.logoURL(r, q, &s)
		cur, err := b.current(r, q)
		resp.StorageReady = cur != nil
		return err
	})
	if err != nil {
		b.serverError(w, r, err)
		return
	}
	u := b.cfg.BaseURL
	resp.LinkAddress = strings.TrimSuffix(u.Host+u.Path, "/")
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, resp)
}

// logoURL is a signed link to the logo, the same for hours so browsers cache
// it, or "" when there is none or its storage can't be used.
func (b *brandingAPI) logoURL(r *http.Request, q *dbgen.Queries, s *dbgen.StudioSetting) string {
	if s.LogoKey == "" || !s.LogoStorageID.Valid {
		return ""
	}
	row, err := q.GetStorageConfig(r.Context(), s.LogoStorageID)
	if err != nil {
		return ""
	}
	bucket, err := b.bucketFor(&row)
	if err != nil {
		return ""
	}
	link, err := bucket.PresignGetFile(r.Context(), s.LogoKey, s.LogoType, time.Now())
	if err != nil {
		return ""
	}
	return link
}

type logoUploadRequest struct {
	ContentType string `json:"contentType"`
	Size        int64  `json:"size"`
}

type logoUploadResponse struct {
	Key       string `json:"key"`
	UploadURL string `json:"uploadUrl"`
	// ContentType must be sent as the PUT's Content-Type: it is signed.
	ContentType string `json:"contentType"`
}

// POST /api/branding/logo returns a link the browser uploads the logo to,
// straight to the bucket. The new logo is used once the page is saved.
func (b *brandingAPI) logoUpload(w http.ResponseWriter, r *http.Request) {
	var req logoUploadRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	ext, ok := logoExt[req.ContentType]
	switch {
	case !ok:
		writeJSON(w, http.StatusBadRequest, apiError{msgLogoType, "logo"})
		return
	case req.Size <= 0 || req.Size > branding.MaxLogoBytes:
		writeJSON(w, http.StatusBadRequest, apiError{msgLogoTooBig, "logo"})
		return
	}
	var cur *dbgen.StorageConfig
	err := b.storageTx(r, func(q *dbgen.Queries) error {
		var err error
		cur, err = b.current(r, q)
		return err
	})
	if err != nil {
		b.serverError(w, r, err)
		return
	}
	if cur == nil {
		writeJSON(w, http.StatusConflict, apiError{msgLogoNoStorage, "logo"})
		return
	}
	bucket, err := b.bucketFor(cur)
	if err != nil {
		b.serverError(w, r, err)
		return
	}
	id := make([]byte, 8)
	_, _ = rand.Read(id)
	key := "branding/logo-" + hex.EncodeToString(id) + ext
	link, err := bucket.PresignPut(r.Context(), key, req.ContentType, time.Now())
	if err != nil {
		b.serverError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, logoUploadResponse{Key: key, UploadURL: link, ContentType: req.ContentType})
}

// POST /api/branding saves the Branding page. A new logo is read back from
// the bucket and checked first (see branding.CheckLogo).
func (b *brandingAPI) save(w http.ResponseWriter, r *http.Request) {
	var req brandingSettings
	if !decodeJSON(w, r, &req) {
		return
	}
	req.StudioName = strings.TrimSpace(req.StudioName)
	color, colorOK := branding.Color(req.PrimaryColor)
	whatsapp, whatsappOK := branding.WhatsApp(req.WhatsApp)
	switch {
	case req.StudioName == "" || utf8.RuneCountInString(req.StudioName) > 100:
		writeJSON(w, http.StatusBadRequest, apiError{msgNoStudioName, "studioName"})
		return
	case !colorOK:
		writeJSON(w, http.StatusBadRequest, apiError{msgBadColor, "primaryColor"})
		return
	case !whatsappOK:
		writeJSON(w, http.StatusBadRequest, apiError{msgBadWhatsApp, "whatsapp"})
		return
	}

	var old dbgen.StudioSetting
	var cur *dbgen.StorageConfig
	err := b.storageTx(r, func(q *dbgen.Queries) error {
		var err error
		if old, err = q.GetStudioSettings(r.Context()); err != nil {
			return err
		}
		cur, err = b.current(r, q)
		return err
	})
	if err != nil {
		b.serverError(w, r, err)
		return
	}

	params := dbgen.SaveBrandingParams{
		Name: req.StudioName, PrimaryColor: color, Whatsapp: whatsapp,
		ShowMadeWith: req.ShowMadeWith, DashboardTheme: req.DashboardTheme,
		LogoKey: old.LogoKey, LogoType: old.LogoType, LogoStorageID: old.LogoStorageID,
	}
	switch req.LogoKey {
	case old.LogoKey:
	case "":
		params.LogoKey, params.LogoType, params.LogoStorageID = "", "", pgtype.UUID{}
	default:
		typ, status, msg := b.checkUploadedLogo(r, cur, req.LogoKey)
		if msg != "" {
			writeJSON(w, status, apiError{msg, "logo"})
			return
		}
		params.LogoKey, params.LogoType, params.LogoStorageID = req.LogoKey, typ, cur.ID
	}

	err = b.db.Tx(r, func(q *dbgen.Queries) error { return q.SaveBranding(r.Context(), params) })
	if err != nil {
		b.serverError(w, r, err)
		return
	}
	if old.LogoKey != "" && old.LogoKey != params.LogoKey {
		b.deleteLogo(r, old)
	}
	b.writeBranding(w, r)
}

// checkUploadedLogo reads a just-uploaded logo from the current storage and
// checks it. A bad file is deleted. On a problem it returns the status and
// message; otherwise the logo's type.
func (b *brandingAPI) checkUploadedLogo(r *http.Request, cur *dbgen.StorageConfig, key string) (typ string, status int, msg string) {
	if !logoKeys.MatchString(key) {
		return "", http.StatusBadRequest, msgLogoMissing
	}
	if cur == nil {
		return "", http.StatusConflict, msgLogoNoStorage
	}
	typ = branding.TypePNG
	if strings.HasSuffix(key, ".svg") {
		typ = branding.TypeSVG
	}
	bucket, err := b.bucketFor(cur)
	if err != nil {
		return "", http.StatusBadGateway, msgLogoStorageErr
	}
	data, err := bucket.ReadSmall(r.Context(), b.client, key, branding.MaxLogoBytes)
	switch {
	case errors.Is(err, storage.ErrNotFound):
		return "", http.StatusBadRequest, msgLogoMissing
	case errors.Is(err, storage.ErrTooLarge):
		msg = msgLogoTooBig
	case err != nil:
		b.logger.WarnContext(r.Context(), "reading the uploaded logo failed", "err", err)
		return "", http.StatusBadGateway, msgLogoStorageErr
	case branding.CheckLogo(typ, data) != nil:
		msg = msgLogoUnsafe
	default:
		return typ, 0, ""
	}
	if err := bucket.Delete(r.Context(), b.client, key); err != nil {
		b.logger.WarnContext(r.Context(), "deleting a refused logo failed", "err", err)
	}
	return "", http.StatusBadRequest, msg
}

// deleteLogo removes a replaced logo from its bucket. A failure only leaves
// a small file behind, so it is logged, not shown.
func (b *brandingAPI) deleteLogo(r *http.Request, old dbgen.StudioSetting) {
	var row dbgen.StorageConfig
	err := b.db.Tx(r, func(q *dbgen.Queries) error {
		var err error
		row, err = q.GetStorageConfig(r.Context(), old.LogoStorageID)
		return err
	})
	var bucket *storage.Bucket
	if err == nil {
		bucket, err = b.bucketFor(&row)
	}
	if err == nil {
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		err = bucket.Delete(ctx, b.client, old.LogoKey)
	}
	if err != nil {
		b.logger.WarnContext(r.Context(), "deleting the old logo failed", "key", old.LogoKey, "err", err)
	}
}
