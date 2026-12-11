package chuno

import (
	"context"
	"net/http"
	"strings"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/db/dbgen"
)

// msgSignIn is requirePermission's answer without a session.
const msgSignIn = "Log in again."

// roleNames are how a refusal names each role.
var roleNames = map[string]string{
	auth.RoleOwner:    "the studio owner",
	auth.RoleEditor:   "an editor",
	auth.RoleUploader: "an uploader",
}

// forbiddenMessage is requirePermission's answer to a user without p. It
// names the roles that do have p, e.g. "Only the studio owner or an editor
// can do that."
func forbiddenMessage(p auth.Permission) string {
	var names []string
	for _, role := range auth.RolesWith(p) {
		names = append(names, roleNames[role])
	}
	switch len(names) {
	case 0:
		return "Nobody can do that."
	case 1:
		return "Only " + names[0] + " can do that."
	default:
		return "Only " + strings.Join(names[:len(names)-1], ", ") + " or " + names[len(names)-1] + " can do that."
	}
}

type userKey struct{}

// requirePermission lets a request through only for a signed-in user whose
// role has permission p: 401 without a session, 403 without the permission.
// The user is then available to the handler from userOf.
func (a *authAPI) requirePermission(p auth.Permission) func(http.Handler) http.Handler {
	msgForbidden := forbiddenMessage(p)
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
