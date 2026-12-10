package chuno

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/db/dbgen"
)

// Messages shown on the Account and owner recovery screens.
const (
	msgNoName         = "Enter your name."
	msgEmailTaken     = "Another account already uses this email."
	msgWrongPassword  = "That isn't your current password."
	msgNoDevice       = "That device is already logged out."
	msgWrongRecovery  = "That code isn't right or has expired. Ask for a new one."
	msgNoRecoveryCode = "Enter the new setup code from the server logs."
)

const (
	maxNameLength = 100
	maxUserAgent  = 512
	maxCityLength = 80
)

// cityHeader is the visitor's city as Cloudflare sends it when its visitor
// location headers are on. It is read only with TRUSTED_PROXY=true: without
// a proxy we control, anyone could send it. We have no geo database and never
// send visitors' IPs to an outside service, so without it the city is left
// out.
const cityHeader = "CF-IPCity"

// maxLiveRecoveryCodes caps how many unexpired recovery codes can wait at once.
const maxLiveRecoveryCodes = 20

func (a *authAPI) cityOf(r *http.Request) string {
	if !a.cfg.TrustedProxy {
		return ""
	}
	return cleanHeader(r.Header.Get(cityHeader), maxCityLength)
}

// cleanHeader keeps a header value safe to store and show: valid UTF-8, no
// control characters, at most max bytes.
func cleanHeader(s string, maxBytes int) string {
	s = strings.ToValidUTF8(s, "")
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, s)
	s = strings.TrimSpace(s)
	for len(s) > maxBytes {
		_, size := utf8.DecodeLastRuneInString(s)
		s = s[:len(s)-size]
	}
	return s
}

var errSignedOut = errors.New("signed out")

// withUser runs fn in a transaction for the signed-in user and their session
// id. It answers 401 when nobody is signed in.
func (a *authAPI) withUser(w http.ResponseWriter, r *http.Request, fn func(q *dbgen.Queries, user dbgen.User, session pgtype.UUID) error) bool {
	return a.replyTx(w, r, func(q *dbgen.Queries) error {
		id, ok := a.cookies.Read(r)
		if !ok {
			return errSignedOut
		}
		session := pgtype.UUID{Bytes: id, Valid: true}
		row, err := q.TouchSession(r.Context(), dbgen.TouchSessionParams{ID: session, LifetimeSeconds: auth.SessionLifetime.Seconds()})
		if errors.Is(err, pgx.ErrNoRows) {
			return errSignedOut
		}
		if err != nil {
			return err
		}
		user, err := q.GetUserByID(r.Context(), row.ID)
		if err != nil {
			return err
		}
		return fn(q, user, session)
	})
}

// replyError rolls back a transaction and answers with a message.
type replyError struct {
	status int
	apiError
}

func (e *replyError) Error() string { return e.apiError.Error }

func reply(status int, msg, field string) error {
	return &replyError{status, apiError{msg, field}}
}

type device struct {
	ID       string    `json:"id"`
	Label    string    `json:"label"`
	City     string    `json:"city,omitempty"`
	LastSeen time.Time `json:"lastSeen"`
	Current  bool      `json:"current"`
}

// GET /api/account/devices: the signed-in user's sessions.
func (a *authAPI) devices(w http.ResponseWriter, r *http.Request) {
	list := []device{}
	ok := a.withUser(w, r, func(q *dbgen.Queries, user dbgen.User, session pgtype.UUID) error {
		rows, err := q.ListUserSessions(r.Context(), dbgen.ListUserSessionsParams{UserID: user.ID, LifetimeSeconds: auth.SessionLifetime.Seconds()})
		for _, s := range rows {
			label := s.DeviceLabel
			if label == "" {
				label = "Unknown browser" // sessions from before devices were recorded
			}
			list = append(list, device{ID: s.ID.String(), Label: label, City: s.City, LastSeen: s.LastSeenAt.Time, Current: s.ID == session})
		}
		return err
	})
	if ok {
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, http.StatusOK, map[string]any{"devices": list})
	}
}

// POST /api/account/devices/{id}/logout ends one of the user's sessions.
func (a *authAPI) logoutDevice(w http.ResponseWriter, r *http.Request) {
	var target pgtype.UUID
	if err := target.Scan(chi.URLParam(r, "id")); err != nil {
		writeJSON(w, http.StatusNotFound, apiError{Error: msgNoDevice})
		return
	}
	current := false
	ok := a.withUser(w, r, func(q *dbgen.Queries, user dbgen.User, session pgtype.UUID) error {
		n, err := q.RevokeUserSession(r.Context(), dbgen.RevokeUserSessionParams{ID: target, UserID: user.ID})
		if err != nil {
			return err
		}
		if n == 0 {
			return reply(http.StatusNotFound, msgNoDevice, "")
		}
		current = target == session
		return nil
	})
	if !ok {
		return
	}
	if current {
		a.cookies.Clear(w, r)
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true, "loggedOut": current})
}

// POST /api/account/devices/logout-others ends every session but this one.
func (a *authAPI) logoutOtherDevices(w http.ResponseWriter, r *http.Request) {
	ok := a.withUser(w, r, func(q *dbgen.Queries, user dbgen.User, session pgtype.UUID) error {
		return q.RevokeOtherSessions(r.Context(), dbgen.RevokeOtherSessionsParams{UserID: user.ID, Keep: session})
	})
	if ok {
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}
}

type profileRequest struct {
	Name  string `json:"name"`
	Email string `json:"email"`
}

// POST /api/account/profile changes the user's name and email.
func (a *authAPI) updateProfile(w http.ResponseWriter, r *http.Request) {
	var req profileRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	req.Email = strings.TrimSpace(req.Email)
	switch {
	case req.Name == "" || utf8.RuneCountInString(req.Name) > maxNameLength:
		writeJSON(w, http.StatusBadRequest, apiError{msgNoName, "name"})
		return
	case !validEmail(req.Email):
		writeJSON(w, http.StatusBadRequest, apiError{msgBadEmail, "email"})
		return
	}
	ok := a.withUser(w, r, func(q *dbgen.Queries, user dbgen.User, _ pgtype.UUID) error {
		err := q.UpdateUserProfile(r.Context(), dbgen.UpdateUserProfileParams{ID: user.ID, Name: req.Name, Email: req.Email})
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return reply(http.StatusConflict, msgEmailTaken, "email")
		}
		return err
	})
	if ok {
		writeJSON(w, http.StatusOK, profileRequest{Name: req.Name, Email: req.Email})
	}
}

type passwordRequest struct {
	CurrentPassword string `json:"currentPassword"`
	NewPassword     string `json:"newPassword"`
}

// POST /api/account/password changes the password and logs out every other
// session. It counts against the login rate limit: each try costs a hash.
func (a *authAPI) changePassword(w http.ResponseWriter, r *http.Request) {
	var req passwordRequest
	if !a.limit(w, r) || !decodeJSON(w, r, &req) {
		return
	}
	if utf8.RuneCountInString(req.NewPassword) < minPasswordLength {
		writeJSON(w, http.StatusBadRequest, apiError{msgShortPass, "newPassword"})
		return
	}
	hash, err := auth.HashPassword(req.NewPassword)
	if err != nil {
		a.serverError(w, r, err)
		return
	}
	ok := a.withUser(w, r, func(q *dbgen.Queries, user dbgen.User, session pgtype.UUID) error {
		match, err := auth.CheckPassword(req.CurrentPassword, user.PasswordHash)
		if err != nil {
			return err
		}
		if !match {
			return reply(http.StatusForbidden, msgWrongPassword, "currentPassword")
		}
		if err := q.UpdateUserPassword(r.Context(), dbgen.UpdateUserPasswordParams{ID: user.ID, PasswordHash: hash}); err != nil {
			return err
		}
		return q.RevokeOtherSessions(r.Context(), dbgen.RevokeOtherSessionsParams{UserID: user.ID, Keep: session})
	})
	if ok {
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}
}

// Owner recovery. With SETUP_CODE_ENABLED on, anyone can ask for a recovery
// code, but it is only printed to the server logs, so only someone who can
// read them (the operator) can use it. The answer is the same whether or not
// an owner exists.

// recoveryOn answers 404 and returns false when SETUP_CODE_ENABLED is off.
func (a *authAPI) recoveryOn(w http.ResponseWriter) bool {
	if !a.cfg.SetupCodeEnabled {
		writeJSON(w, http.StatusNotFound, apiError{Error: "not found"})
	}
	return a.cfg.SetupCodeEnabled
}

// POST /api/recover/request prints a new recovery code to the logs and
// retires the old ones.
func (a *authAPI) requestRecovery(w http.ResponseWriter, r *http.Request) {
	if !a.recoveryOn(w) || !a.limit(w, r) {
		return
	}
	code, hash := auth.NewRecoveryCode()
	made, capped := false, false
	err := a.db.Tx(r, func(q *dbgen.Queries) error {
		if _, err := q.GetOwner(r.Context()); errors.Is(err, pgx.ErrNoRows) {
			return nil
		} else if err != nil {
			return err
		}
		// Earlier codes stay valid until they expire: if a new request ended
		// them, anyone could keep cancelling the owner's code. The cap stops
		// requests from many addresses filling the table and the logs.
		live, err := q.CountLiveRecoveryCodes(r.Context())
		if err != nil {
			return err
		}
		if live >= maxLiveRecoveryCodes {
			capped = true
			return nil
		}
		made = true
		return q.CreateRecoveryCode(r.Context(), dbgen.CreateRecoveryCodeParams{
			CodeHash:  hash,
			ExpiresAt: pgtype.Timestamptz{Time: time.Now().Add(auth.RecoveryCodeLifetime), Valid: true},
		})
	})
	if err != nil {
		a.serverError(w, r, err)
		return
	}
	if made {
		a.logger.WarnContext(r.Context(), "owner recovery: open "+a.cfg.BaseURL.String()+"/recover and enter this setup code. It works once, within 15 minutes",
			"setup_code", code, "ip", clientIPOf(r))
	} else if capped {
		a.logger.WarnContext(r.Context(), "owner recovery asked for, but "+strconv.Itoa(maxLiveRecoveryCodes)+" codes are already waiting; no new code made. Use one printed in the last 15 minutes", "ip", clientIPOf(r))
	} else {
		a.logger.InfoContext(r.Context(), "owner recovery asked for, but there is no owner yet", "ip", clientIPOf(r))
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

type recoverRequest struct {
	Code     string `json:"code"`
	Password string `json:"password"`
}

// checkRecoveryCode returns the newest unused code's id if input matches it.
func checkRecoveryCode(r *http.Request, q *dbgen.Queries, input string) (pgtype.UUID, error) {
	var none pgtype.UUID
	codes, err := q.ListLiveRecoveryCodes(r.Context())
	if err != nil {
		return none, err
	}
	now := time.Now()
	for _, c := range codes {
		stored := auth.StoredRecoveryCode{Hash: c.CodeHash, ExpiresAt: c.ExpiresAt.Time, Used: c.UsedAt.Valid}
		if stored.Matches(input, now) {
			return c.ID, nil
		}
	}
	return none, reply(http.StatusForbidden, msgWrongRecovery, "code")
}

// replyTx runs fn in a transaction and answers a replyError or server error.
func (a *authAPI) replyTx(w http.ResponseWriter, r *http.Request, fn func(q *dbgen.Queries) error) bool {
	err := a.db.Tx(r, fn)
	var re *replyError
	switch {
	case errors.Is(err, errSignedOut):
		writeJSON(w, http.StatusUnauthorized, apiError{Error: msgLoggedOut})
		return false
	case errors.As(err, &re):
		writeJSON(w, re.status, re.apiError)
		return false
	case err != nil:
		a.serverError(w, r, err)
		return false
	}
	return true
}

// POST /api/recover/check tells the recovery screen whether a code is right
// before it asks for the new password. It doesn't use the code up.
func (a *authAPI) checkRecovery(w http.ResponseWriter, r *http.Request) {
	var req recoverRequest
	if !a.recoveryOn(w) || !a.limit(w, r) || !decodeJSON(w, r, &req) {
		return
	}
	if strings.TrimSpace(req.Code) == "" {
		writeJSON(w, http.StatusBadRequest, apiError{msgNoRecoveryCode, "code"})
		return
	}
	ok := a.replyTx(w, r, func(q *dbgen.Queries) error {
		_, err := checkRecoveryCode(r, q, req.Code)
		return err
	})
	if ok {
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}
}

// POST /api/recover uses a recovery code: it sets the owner's new password,
// logs out all of the owner's sessions and signs this device in.
func (a *authAPI) recoverOwner(w http.ResponseWriter, r *http.Request) {
	var req recoverRequest
	if !a.recoveryOn(w) || !a.limit(w, r) || !decodeJSON(w, r, &req) {
		return
	}
	switch {
	case strings.TrimSpace(req.Code) == "":
		writeJSON(w, http.StatusBadRequest, apiError{msgNoRecoveryCode, "code"})
		return
	case utf8.RuneCountInString(req.Password) < minPasswordLength:
		writeJSON(w, http.StatusBadRequest, apiError{msgShortPass, "password"})
		return
	}
	// Check the code before spending a hash on the password.
	if !a.replyTx(w, r, func(q *dbgen.Queries) error { _, err := checkRecoveryCode(r, q, req.Code); return err }) {
		return
	}
	hash, err := auth.HashPassword(req.Password)
	if err != nil {
		a.serverError(w, r, err)
		return
	}
	var sessionID [16]byte
	ok := a.replyTx(w, r, func(q *dbgen.Queries) error {
		id, err := checkRecoveryCode(r, q, req.Code)
		if err != nil {
			return err
		}
		// Only one request can use the code, even two at the same moment.
		n, err := q.UseRecoveryCode(r.Context(), id)
		if err != nil {
			return err
		}
		if n == 0 {
			return reply(http.StatusForbidden, msgWrongRecovery, "code")
		}
		// Recovery worked: no other code waiting in the logs may be used now.
		if err := q.RetireRecoveryCodes(r.Context()); err != nil {
			return err
		}
		owner, err := q.GetOwner(r.Context())
		if err != nil {
			return err
		}
		if err := q.UpdateUserPassword(r.Context(), dbgen.UpdateUserPasswordParams{ID: owner.ID, PasswordHash: hash}); err != nil {
			return err
		}
		if err := q.RevokeAllUserSessions(r.Context(), owner.ID); err != nil {
			return err
		}
		sessionID, err = a.newSession(r, q, owner.ID)
		return err
	})
	if !ok {
		return
	}
	a.logger.WarnContext(r.Context(), "owner password reset with a recovery code; all owner sessions logged out", "ip", clientIPOf(r))
	a.limiter.Reset(clientIPOf(r))
	a.cookies.Set(w, r, sessionID)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
