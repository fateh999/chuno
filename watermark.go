package chuno

import (
	"net/http"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/db/dbgen"
)

// Messages on the Watermark page.
const (
	msgWatermarkOption = "Pick one of the options."
	msgWatermarkText   = "Enter the watermark text, up to 40 characters."
	msgWatermarkAlpha  = "Pick an opacity from 10% to 100%."
)

// The watermark choices. The frontend draws them (WatermarkedPhoto).
var (
	watermarkContents  = []string{"both", "logo", "text"}
	watermarkPositions = []string{
		"top-left", "top-center", "top-right",
		"middle-left", "center", "middle-right",
		"bottom-left", "bottom-center", "bottom-right",
	}
	watermarkSizes  = []string{"small", "medium", "large"}
	watermarkColors = []string{"white", "black", "studio"}
)

const maxWatermarkText = 40

// watermarkSettings is the studio watermark. It is drawn on screen over every
// client photo of a gallery that has the watermark on, so a change applies to
// every gallery at once. It is public: GET /api/config carries it.
type watermarkSettings struct {
	Content string `json:"content"`
	// Text is what the text part says. Unsaved, it is the studio name in
	// capitals.
	Text     string `json:"text"`
	Position string `json:"position"`
	Repeat   bool   `json:"repeat"`
	Size     string `json:"size"`
	// Opacity is a percent, 10 to 100.
	Opacity int    `json:"opacity"`
	Color   string `json:"color"`
}

// watermarkOf reads the watermark from the settings row.
func watermarkOf(s *dbgen.StudioSetting) watermarkSettings {
	text := s.WatermarkText
	if text == "" {
		text = strings.ToUpper(s.Name)
	}
	return watermarkSettings{
		Content: s.WatermarkContent, Text: text, Position: s.WatermarkPosition, Repeat: s.WatermarkRepeat,
		Size: s.WatermarkSize, Opacity: int(s.WatermarkOpacity), Color: s.WatermarkColor,
	}
}

// defaultWatermark is the watermark before setup, as the migration sets it.
func defaultWatermark(studioName string) watermarkSettings {
	return watermarkSettings{
		Content: "both", Text: strings.ToUpper(studioName), Position: "bottom-right",
		Size: "medium", Opacity: 70, Color: "white",
	}
}

func (b *brandingAPI) watermarkRoutes(r chi.Router) {
	r.Group(func(r chi.Router) {
		// The watermark is part of the studio's look: the same people as
		// Branding.
		r.Use(b.requirePermission(auth.PermBrandingManage))
		r.Get("/api/watermark", b.getWatermark)
		r.Post("/api/watermark", b.saveWatermark)
	})
}

// GET /api/watermark
func (b *brandingAPI) getWatermark(w http.ResponseWriter, r *http.Request) {
	var resp watermarkSettings
	err := b.db.Tx(r, func(q *dbgen.Queries) error {
		s, err := q.GetStudioSettings(r.Context())
		resp = watermarkOf(&s)
		return err
	})
	if err != nil {
		b.serverError(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, resp)
}

// POST /api/watermark saves the watermark and returns it.
func (b *brandingAPI) saveWatermark(w http.ResponseWriter, r *http.Request) {
	var req watermarkSettings
	if !decodeJSON(w, r, &req) {
		return
	}
	req.Text = strings.TrimSpace(req.Text)
	switch {
	case !slices.Contains(watermarkContents, req.Content):
		writeJSON(w, http.StatusBadRequest, apiError{msgWatermarkOption, "content"})
		return
	case !slices.Contains(watermarkPositions, req.Position):
		writeJSON(w, http.StatusBadRequest, apiError{msgWatermarkOption, "position"})
		return
	case !slices.Contains(watermarkSizes, req.Size):
		writeJSON(w, http.StatusBadRequest, apiError{msgWatermarkOption, "size"})
		return
	case !slices.Contains(watermarkColors, req.Color):
		writeJSON(w, http.StatusBadRequest, apiError{msgWatermarkOption, "color"})
		return
	case req.Opacity < 10 || req.Opacity > 100:
		writeJSON(w, http.StatusBadRequest, apiError{msgWatermarkAlpha, "opacity"})
		return
	case utf8.RuneCountInString(req.Text) > maxWatermarkText,
		req.Text == "" && req.Content != "logo":
		writeJSON(w, http.StatusBadRequest, apiError{msgWatermarkText, "text"})
		return
	}
	err := b.db.Tx(r, func(q *dbgen.Queries) error {
		return q.SaveWatermark(r.Context(), dbgen.SaveWatermarkParams{
			WatermarkContent: req.Content, WatermarkText: req.Text, WatermarkPosition: req.Position,
			WatermarkRepeat: req.Repeat, WatermarkSize: req.Size,
			WatermarkOpacity: int16(req.Opacity), //nolint:gosec // G115: checked to be 10–100 above
			WatermarkColor:   req.Color,
		})
	})
	if err != nil {
		b.serverError(w, r, err)
		return
	}
	b.getWatermark(w, r)
}
