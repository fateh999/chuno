package chuno

import (
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/db/dbgen"
)

// Messages shown on the Team and Join screens.
const (
	msgNoInviteName  = "Enter a name."
	msgBadRole       = "Pick Editor or Uploader."
	msgAlreadyMember = "Someone on the team already uses this email."
	msgInviteInvalid = "This link isn't valid anymore."
	msgNotFound      = "Not found."
)

// teamRoutes adds the Team page's API (owner only) and the join flow (for
// anyone holding an invite link).
func (a *authAPI) teamRoutes(r chi.Router) {
	r.Group(func(r chi.Router) {
		r.Use(a.requirePermission(auth.PermTeamManage))
		r.Get("/api/team", a.listTeam)
		r.Post("/api/invites", a.createInvite)
		r.Post("/api/invites/{id}/revoke", a.revokeInvite)
		r.Post("/api/team/{id}/role", a.changeRole)
		r.Post("/api/team/{id}/remove", a.removeMember)
	})
	// The token travels in the JSON body, never in an API URL, so it stays
	// out of logs.
	r.Post("/api/join/check", a.checkInvite)
	r.Post("/api/join", a.join)
}

type teamMember struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Email string `json:"email"`
	Role  string `json:"role"`
	// LastActiveAt is the last time any of their sessions was used.
	LastActiveAt *time.Time `json:"lastActiveAt"`
	You          bool       `json:"you"`
}

type pendingInvite struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Email     string    `json:"email"`
	Role      string    `json:"role"`
	ExpiresAt time.Time `json:"expiresAt"`
}

type teamResponse struct {
	Members []teamMember    `json:"members"`
	Invites []pendingInvite `json:"invites"`
}

func toPendingInvite(inv dbgen.Invite) pendingInvite {
	return pendingInvite{ID: inv.ID.String(), Name: inv.Name, Email: inv.Email, Role: inv.Role, ExpiresAt: inv.ExpiresAt.Time}
}

// GET /api/team: members and pending invites.
func (a *authAPI) listTeam(w http.ResponseWriter, r *http.Request) {
	me := userOf(r)
	resp := teamResponse{Members: []teamMember{}, Invites: []pendingInvite{}}
	err := a.db.Tx(r, func(q *dbgen.Queries) error {
		members, err := q.ListMembers(r.Context())
		if err != nil {
			return err
		}
		for _, m := range members {
			tm := teamMember{ID: m.ID.String(), Name: m.Name, Email: m.Email, Role: m.Role, You: m.ID.String() == me.ID}
			if m.LastSeenAt.Valid {
				tm.LastActiveAt = &m.LastSeenAt.Time
			}
			resp.Members = append(resp.Members, tm)
		}
		invites, err := q.ListPendingInvites(r.Context())
		for _, inv := range invites {
			resp.Invites = append(resp.Invites, toPendingInvite(inv))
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

type inviteRequest struct {
	Name  string `json:"name"`
	Email string `json:"email"`
	Role  string `json:"role"`
}

type inviteResponse struct {
	Invite pendingInvite `json:"invite"`
	// Link is shown once. Only a hash of its token is stored, so it can't be
	// shown again.
	Link string `json:"link"`
}

// POST /api/invites makes a one-time invite link. An older pending invite for
// the same email stops working.
func (a *authAPI) createInvite(w http.ResponseWriter, r *http.Request) {
	var req inviteRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	req.Email = strings.TrimSpace(req.Email)
	switch {
	case req.Name == "" || utf8.RuneCountInString(req.Name) > 100:
		writeJSON(w, http.StatusBadRequest, apiError{msgNoInviteName, "name"})
		return
	case !validEmail(req.Email):
		writeJSON(w, http.StatusBadRequest, apiError{msgBadEmail, "email"})
		return
	case !auth.InvitableRole(req.Role):
		writeJSON(w, http.StatusBadRequest, apiError{msgBadRole, "role"})
		return
	}
	creator, err := uuidOf(userOf(r).ID)
	if err != nil {
		a.serverError(w, r, err)
		return
	}
	token, hash := auth.NewInviteToken()
	var inv dbgen.Invite
	errMember := errors.New("already a member")
	err = a.db.Tx(r, func(q *dbgen.Queries) error {
		if _, err := q.GetUserByEmail(r.Context(), req.Email); err == nil {
			return errMember
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if err := q.RevokePendingInvitesForEmail(r.Context(), req.Email); err != nil {
			return err
		}
		inv, err = q.CreateInvite(r.Context(), dbgen.CreateInviteParams{
			Name:      req.Name,
			Email:     req.Email,
			Role:      req.Role,
			TokenHash: hash,
			CreatedBy: creator,
			ExpiresAt: pgtype.Timestamptz{Time: auth.InviteExpiry(time.Now()), Valid: true},
		})
		return err
	})
	if errors.Is(err, errMember) {
		writeJSON(w, http.StatusConflict, apiError{msgAlreadyMember, "email"})
		return
	}
	if err != nil {
		a.serverError(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, inviteResponse{Invite: toPendingInvite(inv), Link: a.cfg.BaseURL.String() + "/join/" + token})
}

// POST /api/invites/{id}/revoke
func (a *authAPI) revokeInvite(w http.ResponseWriter, r *http.Request) {
	a.updateByID(w, r, func(q *dbgen.Queries, id pgtype.UUID) (int64, error) {
		return q.RevokeInvite(r.Context(), id)
	})
}

type roleRequest struct {
	Role string `json:"role"`
}

// POST /api/team/{id}/role switches a member between Editor and Uploader. The
// owner's role can't change, so the owner can't demote themselves.
func (a *authAPI) changeRole(w http.ResponseWriter, r *http.Request) {
	var req roleRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	if !auth.InvitableRole(req.Role) {
		writeJSON(w, http.StatusBadRequest, apiError{msgBadRole, "role"})
		return
	}
	a.updateByID(w, r, func(q *dbgen.Queries, id pgtype.UUID) (int64, error) {
		return q.SetMemberRole(r.Context(), dbgen.SetMemberRoleParams{ID: id, Role: req.Role})
	})
}

// POST /api/team/{id}/remove deletes a member. Their sessions go with them,
// so they are logged out everywhere at once. The owner can't be removed.
func (a *authAPI) removeMember(w http.ResponseWriter, r *http.Request) {
	a.updateByID(w, r, func(q *dbgen.Queries, id pgtype.UUID) (int64, error) {
		return q.DeleteMember(r.Context(), id)
	})
}

// updateByID runs fn on the {id} in the path and answers 204, or 404 when no
// row changed (unknown id, the owner, or an invite already used).
func (a *authAPI) updateByID(w http.ResponseWriter, r *http.Request, fn func(q *dbgen.Queries, id pgtype.UUID) (int64, error)) {
	id, err := uuidOf(chi.URLParam(r, "id"))
	if err != nil {
		writeJSON(w, http.StatusNotFound, apiError{Error: msgNotFound})
		return
	}
	var n int64
	err = a.db.Tx(r, func(q *dbgen.Queries) error {
		var err error
		n, err = fn(q, id)
		return err
	})
	switch {
	case err != nil:
		a.serverError(w, r, err)
	case n == 0:
		writeJSON(w, http.StatusNotFound, apiError{Error: msgNotFound})
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

func uuidOf(s string) (pgtype.UUID, error) {
	var id pgtype.UUID
	err := id.Scan(s)
	return id, err
}

type joinCheckRequest struct {
	Token string `json:"token"`
}

// joinInfo is what the Join screen shows. Only someone holding a usable link
// sees it; every other token gets the same 404.
type joinInfo struct {
	Name      string    `json:"name"`
	Email     string    `json:"email"`
	Role      string    `json:"role"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// POST /api/join/check: who an invite link is for, if it still works.
func (a *authAPI) checkInvite(w http.ResponseWriter, r *http.Request) {
	var req joinCheckRequest
	if !a.limitInvite(w, r) || !decodeJSON(w, r, &req) {
		return
	}
	hash, ok := auth.HashInviteToken(req.Token)
	if !ok {
		a.inviteInvalid(w)
		return
	}
	var inv dbgen.Invite
	err := a.db.Tx(r, func(q *dbgen.Queries) error {
		var err error
		inv, err = q.GetUsableInvite(r.Context(), hash)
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
	writeJSON(w, http.StatusOK, joinInfo{Name: inv.Name, Email: inv.Email, Role: inv.Role, ExpiresAt: inv.ExpiresAt.Time})
}

type joinRequest struct {
	Token    string `json:"token"`
	Name     string `json:"name"`
	Password string `json:"password"`
}

// POST /api/join uses an invite: it makes the account with the invite's
// email and role, marks the link used and signs in.
func (a *authAPI) join(w http.ResponseWriter, r *http.Request) {
	var req joinRequest
	if !a.limitInvite(w, r) || !decodeJSON(w, r, &req) {
		return
	}
	hash, ok := auth.HashInviteToken(req.Token)
	if !ok {
		a.inviteInvalid(w)
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	switch {
	case req.Name == "" || utf8.RuneCountInString(req.Name) > 100:
		writeJSON(w, http.StatusBadRequest, apiError{msgNoInviteName, "name"})
		return
	case utf8.RuneCountInString(req.Password) < minPasswordLength:
		writeJSON(w, http.StatusBadRequest, apiError{msgShortPass, "password"})
		return
	}
	passwordHash, err := auth.HashPassword(req.Password)
	if err != nil {
		a.serverError(w, r, err)
		return
	}
	var sessionID [16]byte
	err = a.db.Tx(r, func(q *dbgen.Queries) error {
		// Claiming first locks the invite row, so of two joins with one link
		// only the first gets past here. If anything below fails, the
		// transaction rolls back and the link still works.
		inv, err := q.ClaimInvite(r.Context(), hash)
		if err != nil {
			return err
		}
		user, err := q.CreateUser(r.Context(), dbgen.CreateUserParams{Name: req.Name, Email: inv.Email, PasswordHash: passwordHash, Role: inv.Role})
		if err != nil {
			return err
		}
		if err := q.SetInviteUser(r.Context(), dbgen.SetInviteUserParams{ID: inv.ID, UserID: user.ID}); err != nil {
			return err
		}
		sessionID, err = a.newSession(r, q, user.ID)
		return err
	})
	var pgErr *pgconn.PgError
	if errors.Is(err, pgx.ErrNoRows) || (errors.As(err, &pgErr) && pgErr.Code == "23505") {
		// Used, expired, revoked, unknown, or the email joined another way.
		a.inviteInvalid(w)
		return
	}
	if err != nil {
		a.serverError(w, r, err)
		return
	}
	a.cookies.Set(w, r, sessionID)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// inviteInvalid is the one answer for every link that doesn't work, so a
// visitor can't tell used, expired, revoked and made-up tokens apart.
func (a *authAPI) inviteInvalid(w http.ResponseWriter) {
	writeJSON(w, http.StatusNotFound, apiError{Error: msgInviteInvalid})
}

// limitInvite counts an invite-link attempt from the client's IP.
func (a *authAPI) limitInvite(w http.ResponseWriter, r *http.Request) bool {
	return a.limitWith(a.inviteLimiter, w, r)
}
