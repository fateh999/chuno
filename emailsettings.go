package chuno

import (
	"context"
	"errors"
	"net/http"
	"net/mail"
	"net/url"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/db/dbgen"
	"github.com/fateh999/chuno/internal/email"
)

// Settings → Email (owner only): the email service notifications go out
// through. The server settings (RESEND_API_KEY) win over the page; with
// EMAIL_SETTINGS_EDITABLE=false the page only shows what the server set.

const (
	msgEmailLocked     = "Email is set in the server settings."
	msgEmailFrom       = "Enter who the emails come from, like Marigold Studio <photos@example.com>."
	msgEmailKey        = "Paste the API key from your email service."
	msgEmailAPI        = "Enter the service's full address, like https://api.resend.com."
	msgEmailOff        = "Set up email first."
	msgEmailUnreadable = "The saved key can't be read any more. Paste it again."
	msgEmailTestFailed = "The test email wasn't sent: "
)

// emailKeyAAD binds a sealed key to this use.
const emailKeyAAD = "email"

func (s *storageAPI) emailRoutes(r chi.Router) {
	r.Group(func(r chi.Router) {
		r.Use(s.requirePermission(auth.PermEmailManage))
		r.Get("/api/email", s.emailStatus)
		r.Post("/api/email", s.saveEmail)
		r.Delete("/api/email", s.removeEmail)
		r.Post("/api/email/test", s.testEmail)
	})
}

// emailStatusResponse never carries the key, only its last characters.
type emailStatusResponse struct {
	// Source is "server" (the server settings), "app" (this page) or "".
	Source   string `json:"source"`
	Editable bool   `json:"editable"`
	From     string `json:"from,omitempty"`
	API      string `json:"api"`
	KeyHint  string `json:"keyHint,omitempty"`
	// Unreadable: SECRET_KEY changed since the key was saved.
	Unreadable bool `json:"unreadable,omitempty"`
}

type emailRequest struct {
	From   string `json:"from"`
	APIKey string `json:"apiKey"` //nolint:gosec // G117: the key comes in once and is sealed
	API    string `json:"api"`
}

// mailIn is the email sender for a studio: the server settings', else this
// page's. nil when email is off or the saved key can't be read.
func (s *storageAPI) mailIn(ctx context.Context, q *dbgen.Queries) (*email.Sender, error) {
	if s.cfg.Email.On() {
		return newMail(s.cfg), nil
	}
	if !s.cfg.EmailSettingsEditable {
		return nil, nil
	}
	row, err := q.GetEmailSettings(ctx)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	key, err := s.sealer.Open(row.ApiKeyEnc, emailKeyAAD)
	if err != nil {
		return nil, nil
	}
	return email.New(row.ApiUrl, key, row.FromAddress), nil
}

// emailOn reports whether notifications can be emailed now.
func (s *storageAPI) emailOn(ctx context.Context, q *dbgen.Queries) (bool, error) {
	m, err := s.mailIn(ctx, q)
	return m != nil, err
}

func (s *storageAPI) emailStatusOf(ctx context.Context, q *dbgen.Queries) (emailStatusResponse, error) {
	st := emailStatusResponse{Editable: s.cfg.EmailSettingsEditable && !s.cfg.Email.On(), API: email.DefaultAPI}
	if s.cfg.Email.On() {
		st.Source, st.From, st.API = "server", s.cfg.Email.From, s.cfg.Email.API
		return st, nil
	}
	if !st.Editable {
		return st, nil
	}
	row, err := q.GetEmailSettings(ctx)
	if errors.Is(err, pgx.ErrNoRows) {
		return st, nil
	}
	if err != nil {
		return st, err
	}
	st.Source, st.From, st.API, st.KeyHint = "app", row.FromAddress, row.ApiUrl, row.KeyHint
	_, err = s.sealer.Open(row.ApiKeyEnc, emailKeyAAD)
	st.Unreadable = err != nil
	return st, nil
}

// GET /api/email
func (s *storageAPI) emailStatus(w http.ResponseWriter, r *http.Request) {
	var st emailStatusResponse
	err := s.db.Tx(r, func(q *dbgen.Queries) error {
		var err error
		st, err = s.emailStatusOf(r.Context(), q)
		return err
	})
	if err != nil {
		s.serverError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

// POST /api/email {from, apiKey, api}: saves the service. An empty apiKey
// keeps the saved one.
func (s *storageAPI) saveEmail(w http.ResponseWriter, r *http.Request) {
	if !s.cfg.EmailSettingsEditable || s.cfg.Email.On() {
		writeJSON(w, http.StatusConflict, apiError{Error: msgEmailLocked})
		return
	}
	var req emailRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	req.From, req.APIKey, req.API = strings.TrimSpace(req.From), strings.TrimSpace(req.APIKey), strings.TrimRight(strings.TrimSpace(req.API), "/")
	if req.API == "" {
		req.API = email.DefaultAPI
	}
	if a, err := mail.ParseAddress(req.From); err != nil || a.Address == "" {
		writeJSON(w, http.StatusBadRequest, apiError{msgEmailFrom, "from"})
		return
	}
	if u, err := url.Parse(req.API); err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || u.RawQuery != "" || u.Fragment != "" {
		writeJSON(w, http.StatusBadRequest, apiError{msgEmailAPI, "api"})
		return
	}
	var st emailStatusResponse
	ok := s.replyTx(w, r, func(q *dbgen.Queries) error {
		sealed, hint := []byte(nil), ""
		if req.APIKey != "" {
			sealed, hint = s.sealer.Seal(req.APIKey, emailKeyAAD), keyHint(req.APIKey)
		} else {
			row, err := q.GetEmailSettings(r.Context())
			if errors.Is(err, pgx.ErrNoRows) {
				return reply(http.StatusBadRequest, msgEmailKey, "apiKey")
			}
			if err != nil {
				return err
			}
			if _, err := s.sealer.Open(row.ApiKeyEnc, emailKeyAAD); err != nil {
				return reply(http.StatusBadRequest, msgEmailUnreadable, "apiKey")
			}
			sealed, hint = row.ApiKeyEnc, row.KeyHint
		}
		params := dbgen.SaveEmailSettingsParams{ApiUrl: req.API, FromAddress: req.From, ApiKeyEnc: sealed, KeyHint: hint}
		if err := q.SaveEmailSettings(r.Context(), params); err != nil {
			return err
		}
		var err error
		st, err = s.emailStatusOf(r.Context(), q)
		return err
	})
	if !ok {
		return
	}
	s.logger.InfoContext(r.Context(), "email settings saved")
	writeJSON(w, http.StatusOK, st)
}

// DELETE /api/email turns email off.
func (s *storageAPI) removeEmail(w http.ResponseWriter, r *http.Request) {
	if !s.cfg.EmailSettingsEditable || s.cfg.Email.On() {
		writeJSON(w, http.StatusConflict, apiError{Error: msgEmailLocked})
		return
	}
	var st emailStatusResponse
	ok := s.replyTx(w, r, func(q *dbgen.Queries) error {
		if err := q.DeleteEmailSettings(r.Context()); err != nil {
			return err
		}
		var err error
		st, err = s.emailStatusOf(r.Context(), q)
		return err
	})
	if ok {
		writeJSON(w, http.StatusOK, st)
	}
}

type emailTestResponse struct {
	SentTo string `json:"sentTo"`
}

// POST /api/email/test sends a test email to the signed-in owner.
func (s *storageAPI) testEmail(w http.ResponseWriter, r *http.Request) {
	var sender *email.Sender
	studio := ""
	err := s.db.Tx(r, func(q *dbgen.Queries) error {
		var err error
		if sender, err = s.mailIn(r.Context(), q); err != nil {
			return err
		}
		if st, err := q.GetStudioSettings(r.Context()); err == nil {
			studio = st.Name
		}
		return nil
	})
	if err != nil {
		s.serverError(w, r, err)
		return
	}
	if sender == nil {
		writeJSON(w, http.StatusConflict, apiError{Error: msgEmailOff})
		return
	}
	to := userOf(r).Email
	n := notice{
		Subject:  "Test email from Chuno Photos",
		Lines:    []string{"Email works. Notifications, like when a family sends their picks, will come like this."},
		Button:   "Choose your emails",
		Link:     s.cfg.BaseURL.JoinPath("settings", "account").String(),
		Studio:   studio,
		Settings: s.cfg.BaseURL.JoinPath("settings", "account").String(),
	}
	text, html, err := n.render()
	if err != nil {
		s.serverError(w, r, err)
		return
	}
	if err := sender.Send(r.Context(), email.Message{To: to, Subject: n.Subject, Text: text, HTML: html}); err != nil {
		s.logger.WarnContext(r.Context(), "test email failed", "err", err)
		writeJSON(w, http.StatusBadGateway, apiError{Error: msgEmailTestFailed + strings.TrimPrefix(err.Error(), "send email: ")})
		return
	}
	writeJSON(w, http.StatusOK, emailTestResponse{SentTo: to})
}

// keyHint is the key's last 4 characters.
func keyHint(key string) string {
	if len(key) <= 8 {
		return ""
	}
	return key[len(key)-4:]
}
