package chuno

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/db"
)

// withRole adds a user with role straight to the database (invites arrive
// with the team routes) and signs them in.
func (a *authTest) withRole(email, role string) *http.Cookie {
	a.t.Helper()
	hash, err := auth.HashPassword("a long password")
	if err != nil {
		a.t.Fatal(err)
	}
	_, err = a.pool.Exec(a.ctx, "INSERT INTO "+pgx.Identifier{a.schema, "users"}.Sanitize()+
		" (name, email, password_hash, role) VALUES ($1, $2, $3, $4)", role, email, hash, role)
	if err != nil {
		a.t.Fatal(err)
	}
	b, _ := json.Marshal(loginRequest{Email: email, Password: "a long password"}) //nolint:gosec // G117: test credentials
	return sessionCookie(a.t, a.post("/api/login", string(b), nil))
}

func TestSessionPermissions(t *testing.T) {
	a := newAuthTest(t)
	owner := a.owner()
	uploader := a.withRole("sameer@example.com", auth.RoleUploader)
	if got := a.session(owner).User.Permissions; !slices.Contains(got, string(auth.PermTeamManage)) {
		t.Errorf("owner permissions = %v", got)
	}
	if got := a.session(uploader).User.Permissions; !slices.Equal(got, []string{string(auth.PermPhotosUpload)}) {
		t.Errorf("uploader permissions = %v", got)
	}
}

// Gallery, export and storage routes arrive in later issues. This registers
// stand-ins guarded the way they will be, to show an Uploader gets 403.
func TestRequirePermission(t *testing.T) {
	a := newAuthTest(t)
	owner := a.owner()
	editor := a.withRole("pooja@example.com", auth.RoleEditor)
	uploader := a.withRole("sameer@example.com", auth.RoleUploader)

	cfg := testConfig(t, map[string]string{"DB_SCHEMA": a.schema})
	database := db.New(a.pool, func(*http.Request) (string, error) { return a.schema, nil })
	api := newAuthAPI(cfg, database, nil, quietLogger)
	r := chi.NewRouter()
	ok := func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"user": userOf(r).Email})
	}
	r.With(api.requirePermission(auth.PermGalleriesManage)).Post("/api/galleries/{id}/settings", ok)
	r.With(api.requirePermission(auth.PermExportsRead)).Get("/api/galleries/{id}/export", ok)
	r.With(api.requirePermission(auth.PermPhotosUpload)).Post("/api/galleries/{id}/photos", ok)
	r.With(api.requirePermission(auth.PermTeamManage)).Get("/api/team", ok)
	r.With(api.requirePermission(auth.PermStorageManage)).Post("/api/storage", ok)

	call := func(method, path string, ck *http.Cookie) int {
		req := httptest.NewRequest(method, path, strings.NewReader("{}"))
		req.Header.Set("Content-Type", "application/json")
		if ck != nil {
			req.AddCookie(ck)
		}
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		return rec.Code
	}
	tests := []struct {
		method, path                  string
		owner, editor, uploader, none int
	}{
		{"POST", "/api/galleries/1/settings", 200, 200, 403, 401},
		{"GET", "/api/galleries/1/export", 200, 200, 403, 401},
		{"POST", "/api/galleries/1/photos", 200, 200, 200, 401},
		{"GET", "/api/team", 200, 403, 403, 401},
		{"POST", "/api/storage", 200, 403, 403, 401},
	}
	for _, tt := range tests {
		for who, c := range map[string]struct {
			ck   *http.Cookie
			want int
		}{"owner": {owner, tt.owner}, "editor": {editor, tt.editor}, "uploader": {uploader, tt.uploader}, "signed out": {nil, tt.none}} {
			if got := call(tt.method, tt.path, c.ck); got != c.want {
				t.Errorf("%s %s as %s: %d, want %d", tt.method, tt.path, who, got, c.want)
			}
		}
	}
}

func TestForbiddenMessage(t *testing.T) {
	tests := []struct {
		p    auth.Permission
		want string
	}{
		{auth.PermTeamManage, "Only the studio owner can do that."},
		{auth.PermStorageManage, "Only the studio owner can do that."},
		{auth.PermGalleriesManage, "Only the studio owner or an editor can do that."},
		{auth.PermPhotosUpload, "Only the studio owner, an editor or an uploader can do that."},
		{auth.Permission("nope"), "Nobody can do that."},
	}
	for _, tt := range tests {
		if got := forbiddenMessage(tt.p); got != tt.want {
			t.Errorf("forbiddenMessage(%s) = %q, want %q", tt.p, got, tt.want)
		}
	}
}
