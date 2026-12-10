package chuno

import (
	"context"
	"net/http"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/db/dbgen"
)

// Answers from requirePermission.
const (
	msgSignIn    = "Log in again."
	msgForbidden = "Only the studio owner can do that."
)

type userKey struct{}

// requirePermission lets a request through only for a signed-in user whose
// role has permission p: 401 without a session, 403 without the permission.
// The user is then available to the handler from userOf.
func (a *authAPI) requirePermission(p auth.Permission) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var user *sessionUser
			err := a.db.Tx(r, func(q *dbgen.Queries) error {
				var err error
				user, err = a.currentUser(r, q)
				return err
			})
			switch {
			case err != nil:
				a.serverError(w, r, err)
			case user == nil:
				writeJSON(w, http.StatusUnauthorized, apiError{Error: msgSignIn})
			case !auth.Can(user.Role, p):
				writeJSON(w, http.StatusForbidden, apiError{Error: msgForbidden})
			default:
				next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), userKey{}, user)))
			}
		})
	}
}

// userOf is the user requirePermission let through.
func userOf(r *http.Request) *sessionUser {
	u, _ := r.Context().Value(userKey{}).(*sessionUser)
	return u
}
