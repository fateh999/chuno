package auth

import "slices"

// Roles. A studio has exactly one owner (made by first-run setup); everyone
// else joins with an invite as an editor or an uploader.
const (
	RoleOwner    = "owner"
	RoleEditor   = "editor"
	RoleUploader = "uploader"
)

// Permission names one thing a role may do. API routes ask for a permission,
// never a role, so what a role can do is decided only in rolePermissions.
type Permission string

// Permissions. Gallery, export and storage routes arrive in later issues and
// guard themselves with these.
const (
	// PermGalleriesManage: create and edit galleries, their settings and
	// client links.
	PermGalleriesManage Permission = "galleries.manage"
	// PermExportsRead: download selections and CSV exports.
	PermExportsRead Permission = "exports.read"
	// PermPhotosUpload: upload photos to a gallery.
	PermPhotosUpload Permission = "photos.upload"
	// PermTeamManage: invite, change and remove team members.
	PermTeamManage Permission = "team.manage"
	// PermStorageManage: change the storage connection.
	PermStorageManage Permission = "storage.manage"
	// PermBrandingManage: change the studio's name, logo, theme colour and
	// client-link settings. They speak for the studio on every client link,
	// so only the owner may.
	PermBrandingManage Permission = "branding.manage"
	// PermUpdatesView: see the "new version" banner and close it. Only the
	// owner runs the server, so only the owner is told about updates.
	PermUpdatesView Permission = "updates.view"
	// PermEmailManage: set the email service notifications go out through.
	PermEmailManage Permission = "email.manage"
)

var rolePermissions = map[string][]Permission{
	RoleOwner:    {PermGalleriesManage, PermExportsRead, PermPhotosUpload, PermTeamManage, PermStorageManage, PermBrandingManage, PermUpdatesView, PermEmailManage},
	RoleEditor:   {PermGalleriesManage, PermExportsRead, PermPhotosUpload},
	RoleUploader: {PermPhotosUpload},
}

// Can reports whether role has permission p. Unknown roles have none.
func Can(role string, p Permission) bool {
	return slices.Contains(rolePermissions[role], p)
}

// roleOrder is the order roles are listed in, most powerful first.
var roleOrder = []string{RoleOwner, RoleEditor, RoleUploader}

// RolesWith lists the roles that have permission p, most powerful first.
func RolesWith(p Permission) []string {
	var out []string
	for _, role := range roleOrder {
		if Can(role, p) {
			out = append(out, role)
		}
	}
	return out
}

// Permissions lists what role may do, for the frontend to show or hide
// screens. The API checks again on every request.
func Permissions(role string) []string {
	out := []string{}
	for _, p := range rolePermissions[role] {
		out = append(out, string(p))
	}
	return out
}

// InvitableRole reports whether an invite can give role. Nobody can be
// invited as, or changed into, the owner.
func InvitableRole(role string) bool {
	return role == RoleEditor || role == RoleUploader
}
