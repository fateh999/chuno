package chuno

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"mime"
	"net/http"
	"net/mail"
	"net/netip"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/config"
	"github.com/fateh999/chuno/internal/db"
	"github.com/fateh999/chuno/internal/db/dbgen"
)

// roleOwner is the studio owner, made by first-run setup. The database
// allows only one.
const roleOwner = auth.RoleOwner

const minPasswordLength = 10

// Error messages shown on the Setup and Login screens.
const (
	msgWrongCode    = "That setup code isn't right. Use the latest one from the server logs."
	msgWrongLogin   = "Wrong email or password."
	msgSetupDone    = "This studio is already set up. Log in instead."
	msgTooMany      = "Too many tries. Try again in %d minutes."
	msgShortPass    = "Use at least 10 characters."
	msgBadEmail     = "Enter a valid email address."
	msgNoStudioName = "Enter your studio name."
	msgNoCode       = "Enter the setup code from the server logs."
	msgLoggedOut    = "You're logged out. Log in again."
)

// startSetup makes the first-run setup code when SETUP_CODE_ENABLED is on and
// DB_SCHEMA has no users yet, and prints it to the logs. It returns nil when
// setup isn't needed.
func startSetup(ctx context.Context, cfg *config.Config, pool *pgxpool.Pool, logger *slog.Logger) (*auth.SetupCode, error) {
	if !cfg.SetupCodeEnabled {
		return nil, nil
	}
	var users int64
	err := db.InSchema(ctx, pool, cfg.DBSchema, func(q *dbgen.Queries) error {
		var err error
		users, err = q.CountUsers(ctx)
		return err
	})
	if err != nil || users > 0 {
		return nil, err
	}
	code := auth.NewSetupCode()
	logger.Warn("no owner yet: open "+cfg.BaseURL.String()+"/setup and enter this setup code", "setup_code", code.String())
	return code, nil
}

// authAPI serves setup, login, logout and the current session.
type authAPI struct {
	cfg     *config.Config
	db      *db.DB
	setup   *auth.SetupCode
	cookies *auth.Cookies
	limiter *auth.Limiter
	// inviteLimiter counts invite-link look-ups and joins.
	inviteLimiter *auth.Limiter
	logger        *slog.Logger
}

func newAuthAPI(cfg *config.Config, database *db.DB, setup *auth.SetupCode, logger *slog.Logger) *authAPI {
	return &authAPI{
		cfg:           cfg,
		db:            database,
		setup:         setup,
		cookies:       auth.NewCookies(cfg.SecretKey, cfg.TrustedProxy),
		limiter:       auth.NewLimiter(auth.LoginAttempts, auth.LoginWindow),
		inviteLimiter: auth.NewLimiter(auth.InviteAttempts, auth.InviteWindow),
		logger:        logger,
	}
}

type apiError struct {
	Error string `json:"error"`
	Field string `json:"field,omitempty"`
}

type sessionUser struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Email string `json:"email"`
	Role  string `json:"role"`
	// Permissions tell the frontend which screens to show. The API checks
	// them again on every request (requirePermission).
	Permissions []string `json:"permissions"`
}

// checklist is the dashboard's "Getting set up" card.
type checklist struct {
	StudioCreated bool `json:"studioCreated"`
	BrandingAdded bool `json:"brandingAdded"` // the Branding page was saved
	StorageReady  bool `json:"storageReady"`
	TeamInvited   bool `json:"teamInvited"`
}

type sessionResponse struct {
	User      *sessionUser `json:"user"`
	SetupOpen bool         `json:"setupOpen"`
	Checklist *checklist   `json:"checklist,omitempty"`
}

// currentUser returns the signed-in user, or nil.
func (a *authAPI) currentUser(r *http.Request, q *dbgen.Queries) (*sessionUser, error) {
	id, ok := a.cookies.Read(r)
	if !ok {
		return nil, nil
	}
	row, err := q.TouchSession(r.Context(), dbgen.TouchSessionParams{
		ID:              pgtype.UUID{Bytes: id, Valid: true},
		LifetimeSeconds: auth.SessionLifetime.Seconds(),
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &sessionUser{ID: row.ID.String(), Name: row.Name, Email: row.Email, Role: row.Role, Permissions: auth.Permissions(row.Role)}, nil
}

// GET /api/session: who is signed in, and whether first-run setup is open.
func (a *authAPI) session(w http.ResponseWriter, r *http.Request) {
	var resp sessionResponse
	err := a.db.Tx(r, func(q *dbgen.Queries) error {
		user, err := a.currentUser(r, q)
		if err != nil {
			return err
		}
		resp.User = user
		if user == nil {
			resp.SetupOpen, err = a.setupOpen(r, q)
			return err
		}
		settings, err := q.GetStudioSettings(r.Context())
		if err != nil {
			return err
		}
		invited, err := q.AnyInvites(r.Context())
		if err != nil {
			return err
		}
		storageOK, err := storageReady(r, q, a.cfg.S3.Configured())
		resp.Checklist = &checklist{
			StudioCreated: settings.Name != "", BrandingAdded: settings.BrandingSavedAt.Valid,
			StorageReady: storageOK, TeamInvited: invited,
		}
		return err
	})
	if err != nil {
		a.serverError(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, resp)
}

func (a *authAPI) setupOpen(r *http.Request, q *dbgen.Queries) (bool, error) {
	if !a.cfg.SetupCodeEnabled || !a.setup.Active() {
		return false, nil
	}
	n, err := q.CountUsers(r.Context())
	return n == 0, err
}

type setupRequest struct {
	Code       string `json:"code"`
	StudioName string `json:"studioName"`
	Email      string `json:"email"`
	Password   string `json:"password"`
}

// POST /api/setup creates the owner and the studio, then signs in.
func (a *authAPI) createOwner(w http.ResponseWriter, r *http.Request) {
	if !a.cfg.SetupCodeEnabled {
		writeJSON(w, http.StatusNotFound, apiError{Error: "not found"})
		return
	}
	var req setupRequest
	if !a.limit(w, r) || !decodeJSON(w, r, &req) {
		return
	}
	if !a.setup.Active() {
		writeJSON(w, http.StatusConflict, apiError{Error: msgSetupDone})
		return
	}
	req.StudioName = strings.TrimSpace(req.StudioName)
	req.Email = strings.TrimSpace(req.Email)
	switch {
	case strings.TrimSpace(req.Code) == "":
		writeJSON(w, http.StatusBadRequest, apiError{msgNoCode, "code"})
		return
	case req.StudioName == "" || utf8.RuneCountInString(req.StudioName) > 100:
		writeJSON(w, http.StatusBadRequest, apiError{msgNoStudioName, "studioName"})
		return
	case !validEmail(req.Email):
		writeJSON(w, http.StatusBadRequest, apiError{msgBadEmail, "email"})
		return
	case utf8.RuneCountInString(req.Password) < minPasswordLength:
		writeJSON(w, http.StatusBadRequest, apiError{msgShortPass, "password"})
		return
	}
	if !a.setup.Check(req.Code) {
		writeJSON(w, http.StatusForbidden, apiError{msgWrongCode, "code"})
		return
	}
	hash, err := auth.HashPassword(req.Password)
	if err != nil {
		a.serverError(w, r, err)
		return
	}

	var sessionID [16]byte
	errDone := errors.New("already set up")
	err = a.db.Tx(r, func(q *dbgen.Queries) error {
		// The users_one_owner index also stops a setup running at the same
		// moment; this check just gives the common case a clear answer.
		n, err := q.CountUsers(r.Context())
		if err != nil {
			return err
		}
		if n > 0 {
			return errDone
		}
		user, err := q.CreateUser(r.Context(), dbgen.CreateUserParams{Email: req.Email, PasswordHash: hash, Role: roleOwner})
		if err != nil {
			return err
		}
		if err := q.SetStudioName(r.Context(), req.StudioName); err != nil {
			return err
		}
		sessionID, err = a.newSession(r, q, user.ID)
		return err
	})
	var pgErr *pgconn.PgError
	if errors.Is(err, errDone) || (errors.As(err, &pgErr) && pgErr.Code == "23505") {
		a.setup.Use()
		writeJSON(w, http.StatusConflict, apiError{Error: msgSetupDone})
		return
	}
	if err != nil {
		a.serverError(w, r, err)
		return
	}
	a.setup.Use()
	a.limiter.Reset(clientIPOf(r))
	a.cookies.Set(w, r, sessionID)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

type loginRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

// POST /api/login
func (a *authAPI) login(w http.ResponseWriter, r *http.Request) {
	var req loginRequest
	if !a.limit(w, r) || !decodeJSON(w, r, &req) {
		return
	}
	var sessionID [16]byte
	ok := false
	err := a.db.Tx(r, func(q *dbgen.Queries) error {
		user, err := q.GetUserByEmail(r.Context(), strings.TrimSpace(req.Email))
		if errors.Is(err, pgx.ErrNoRows) {
			auth.CheckNoUser(req.Password)
			return nil
		}
		if err != nil {
			return err
		}
		if ok, err = auth.CheckPassword(req.Password, user.PasswordHash); err != nil || !ok {
			return err
		}
		sessionID, err = a.newSession(r, q, user.ID)
		return err
	})
	if err != nil {
		a.serverError(w, r, err)
		return
	}
	if !ok {
		writeJSON(w, http.StatusUnauthorized, apiError{Error: msgWrongLogin})
		return
	}
	a.limiter.Reset(clientIPOf(r))
	a.cookies.Set(w, r, sessionID)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// POST /api/logout ends this device's session.
func (a *authAPI) logout(w http.ResponseWriter, r *http.Request) {
	if id, ok := a.cookies.Read(r); ok {
		err := a.db.Tx(r, func(q *dbgen.Queries) error {
			return q.RevokeSession(r.Context(), pgtype.UUID{Bytes: id, Valid: true})
		})
		if err != nil {
			a.serverError(w, r, err)
			return
		}
	}
	a.cookies.Clear(w, r)
	w.WriteHeader(http.StatusNoContent)
}

// newSession starts a session for the user on this device. It records the
// browser for the Account page's device list, and the city when a trusted
// proxy sends one (see cityOf).
func (a *authAPI) newSession(r *http.Request, q *dbgen.Queries, userID pgtype.UUID) ([16]byte, error) {
	ua := cleanHeader(r.Header.Get("User-Agent"), maxUserAgent)
	params := dbgen.CreateSessionParams{
		UserID:      userID,
		DeviceLabel: auth.DeviceLabel(ua),
		UserAgent:   ua,
		City:        a.cityOf(r),
	}
	if ip, err := netip.ParseAddr(clientIPOf(r)); err == nil {
		params.IP = &ip
	}
	id, err := q.CreateSession(r.Context(), params)
	return id.Bytes, err
}

// limit counts a login or setup attempt from the client's IP and answers
// 429 when it is over the limit.
func (a *authAPI) limit(w http.ResponseWriter, r *http.Request) bool {
	return a.limitWith(a.limiter, w, r)
}

func (a *authAPI) limitWith(l *auth.Limiter, w http.ResponseWriter, r *http.Request) bool {
	ok, wait := l.Allow(clientIPOf(r))
	if !ok {
		minutes := int(wait.Round(time.Minute) / time.Minute)
		minutes = max(minutes, 1)
		w.Header().Set("Retry-After", fmt.Sprint(int(wait.Seconds())+1))
		writeJSON(w, http.StatusTooManyRequests, apiError{Error: fmt.Sprintf(msgTooMany, minutes)})
	}
	return ok
}

// clientIPOf is the IP the clientIP middleware found (it honours
// TRUSTED_PROXY).
func clientIPOf(r *http.Request) string { return middleware.GetClientIP(r.Context()) }

func validEmail(s string) bool {
	addr, err := mail.ParseAddress(s)
	return err == nil && addr.Address == s && len(s) <= 254
}

const maxJSONBody = 16 << 10

func decodeJSON(w http.ResponseWriter, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxJSONBody)
	if err := json.NewDecoder(r.Body).Decode(v); err != nil {
		writeJSON(w, http.StatusBadRequest, apiError{Error: "Bad request."})
		return false
	}
	return true
}

func (a *authAPI) serverError(w http.ResponseWriter, r *http.Request, err error) {
	a.logger.ErrorContext(r.Context(), "request failed", "err", err, "request_id", middleware.GetReqID(r.Context()))
	writeJSON(w, http.StatusInternalServerError, apiError{Error: "Something went wrong. Try again."})
}

// csrfProtect blocks cross-site state-changing requests. Browsers mark
// cross-site requests with Sec-Fetch-Site (or Origin), and the API only takes
// JSON, which a cross-site form can't send without a CORS preflight we never
// allow. Together with SameSite=Lax cookies this covers every unsafe method.
func csrfProtect(baseURL string) func(http.Handler) http.Handler {
	cop := http.NewCrossOriginProtection()
	_ = cop.AddTrustedOrigin(baseURL) // config already checked it is scheme://host
	cop.SetDenyHandler(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusForbidden, apiError{Error: "Cross-site request blocked."})
	}))
	return func(next http.Handler) http.Handler {
		return cop.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if isUnsafe(r.Method) && strings.HasPrefix(r.URL.Path, "/api/") {
				mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
				if mt != "application/json" {
					writeJSON(w, http.StatusUnsupportedMediaType, apiError{Error: "Send JSON."})
					return
				}
			}
			next.ServeHTTP(w, r)
		}))
	}
}

func isUnsafe(method string) bool {
	return method != http.MethodGet && method != http.MethodHead && method != http.MethodOptions
}
