package chuno

import (
	"errors"
	"net/http"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/db/dbgen"
)

// resetRoutes adds password reset links: the owner makes one for a member on
// the Team page, and the member uses it to set a new password. The owner
// can't get one; the owner recovers with a setup code (account.go).
func (a *authAPI) resetRoutes(r chi.Router) {
	r.With(a.requirePermission(auth.PermTeamManage)).Post("/api/team/{id}/reset-link", a.createResetLink)
	// As with invites, the token travels in the JSON body, never in an API
	// URL, so it stays out of logs.
	r.Post("/api/reset/check", a.checkResetLink)
	r.Post("/api/reset", a.resetPassword)
}

// resetLinkResponse is what the owner sees once. Only a hash of the token is
// stored, so the link can't be shown again.
type resetLinkResponse struct {
	Name      string    `json:"name"`
	Link      string    `json:"link"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// POST /api/team/{id}/reset-link makes a one-time, 48-hour reset link for a
// member. Their older reset links stop working. The owner, unknown ids and
// removed members all get 404.
func (a *authAPI) createResetLink(w http.ResponseWriter, r *http.Request) {
	id, err := uuidOf(chi.URLParam(r, "id"))
	if err != nil {
		writeJSON(w, http.StatusNotFound, apiError{Error: msgNotFound})
		return
	}
	creator, err := uuidOf(userOf(r).ID)
	if err != nil {
		a.serverError(w, r, err)
		return
	}
	token, hash := auth.NewInviteToken()
	var member dbgen.User
	var link dbgen.ResetLink
	err = a.db.Tx(r, func(q *dbgen.Queries) error {
		var err error
		if member, err = q.LockMember(r.Context(), id); err != nil {
			return err
		}
		if err := q.RevokePendingResetLinks(r.Context(), member.ID); err != nil {
			return err
		}
		link, err = q.CreateResetLink(r.Context(), dbgen.CreateResetLinkParams{
			UserID:    member.ID,
			TokenHash: hash,
			CreatedBy: creator,
			ExpiresAt: pgtype.Timestamptz{Time: auth.InviteExpiry(time.Now()), Valid: true},
		})
		return err
	})
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusNotFound, apiError{Error: msgNotFound})
		return
	}
	if err != nil {
		a.serverError(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, resetLinkResponse{
		Name:      member.Name,
		Link:      a.cfg.BaseURL.String() + "/reset/" + token,
		ExpiresAt: link.ExpiresAt.Time,
	})
}

// resetInfo is what the reset page shows. Only someone holding a usable link
// sees it; every other token gets the same 404 as a bad invite.
type resetInfo struct {
	Name      string    `json:"name"`
	Email     string    `json:"email"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// POST /api/reset/check: who a reset link is for, if it still works.
func (a *authAPI) checkResetLink(w http.ResponseWriter, r *http.Request) {
	var req joinCheckRequest
	if !a.limitInvite(w, r) || !decodeJSON(w, r, &req) {
		return
	}
	hash, ok := auth.HashInviteToken(req.Token)
	if !ok {
		a.inviteInvalid(w)
		return
	}
	var row dbgen.GetUsableResetLinkRow
	err := a.db.Tx(r, func(q *dbgen.Queries) error {
		var err error
		row, err = q.GetUsableResetLink(r.Context(), hash)
		return err
	})
	if errors.Is(err, pgx.ErrNoRows) {
		a.inviteInvalid(w)
		return
	}
	if err != nil {
		a.serverError(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, resetInfo{Name: row.Name, Email: row.Email, ExpiresAt: row.ExpiresAt.Time})
}

type resetRequest struct {
	Token    string `json:"token"`
	Password string `json:"password"`
}

// POST /api/reset uses a reset link: it sets the member's new password, logs
// them out on every device, marks the link used and signs this device in.
func (a *authAPI) resetPassword(w http.ResponseWriter, r *http.Request) {
	var req resetRequest
	if !a.limitInvite(w, r) || !decodeJSON(w, r, &req) {
		return
	}
	hash, ok := auth.HashInviteToken(req.Token)
	if !ok {
		a.inviteInvalid(w)
		return
	}
	if utf8.RuneCountInString(req.Password) < minPasswordLength {
		writeJSON(w, http.StatusBadRequest, apiError{msgShortPass, "password"})
		return
	}
	passwordHash, err := auth.HashPassword(req.Password)
	if err != nil {
		a.serverError(w, r, err)
		return
	}
	var sessionID [16]byte
	var userID pgtype.UUID
	err = a.db.Tx(r, func(q *dbgen.Queries) error {
		// Claiming first locks the link's row, so of two resets with one link
		// only the first gets past here. If anything below fails, the
		// transaction rolls back and the link still works.
		var err error
		if userID, err = q.ClaimResetLink(r.Context(), hash); err != nil {
			return err
		}
		if err := q.UpdateUserPassword(r.Context(), dbgen.UpdateUserPasswordParams{ID: userID, PasswordHash: passwordHash}); err != nil {
			return err
		}
		if err := q.RevokeAllUserSessions(r.Context(), userID); err != nil {
			return err
		}
		sessionID, err = a.newSession(r, q, userID)
		return err
	})
	if errors.Is(err, pgx.ErrNoRows) {
		// Used, expired, revoked, replaced, unknown, or the member was removed.
		a.inviteInvalid(w)
		return
	}
	if err != nil {
		a.serverError(w, r, err)
		return
	}
	a.logger.InfoContext(r.Context(), "member password reset with a reset link; their other sessions logged out",
		"user_id", userID.String(), "ip", clientIPOf(r))
	a.cookies.Set(w, r, sessionID)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
