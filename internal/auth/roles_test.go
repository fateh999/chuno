package auth

import (
	"slices"
	"testing"
)

func TestPermissions(t *testing.T) {
	all := []Permission{PermGalleriesManage, PermExportsRead, PermPhotosUpload, PermTeamManage, PermStorageManage, PermBrandingManage, PermUpdatesView, PermEmailManage}
	want := map[string][]Permission{
		RoleOwner:    all,
		RoleEditor:   {PermGalleriesManage, PermExportsRead, PermPhotosUpload},
		RoleUploader: {PermPhotosUpload},
		"":           nil,
		"member":     nil,
		"Owner":      nil,
	}
	for role, allowed := range want {
		for _, p := range all {
			has := false
			for _, a := range allowed {
				has = has || a == p
			}
			if got := Can(role, p); got != has {
				t.Errorf("Can(%q, %s) = %v, want %v", role, p, got, has)
			}
		}
		if got := len(Permissions(role)); got != len(allowed) {
			t.Errorf("Permissions(%q) = %d entries, want %d", role, got, len(allowed))
		}
	}
	if Permissions("nobody") == nil {
		t.Error("Permissions of an unknown role should be an empty list, not nil")
	}
}

func TestInvitableRole(t *testing.T) {
	for role, want := range map[string]bool{RoleEditor: true, RoleUploader: true, RoleOwner: false, "": false, "admin": false} {
		if got := InvitableRole(role); got != want {
			t.Errorf("InvitableRole(%q) = %v", role, got)
		}
	}
}

func TestRolesWith(t *testing.T) {
	tests := []struct {
		p    Permission
		want []string
	}{
		{PermTeamManage, []string{RoleOwner}},
		{PermGalleriesManage, []string{RoleOwner, RoleEditor}},
		{PermPhotosUpload, []string{RoleOwner, RoleEditor, RoleUploader}},
		{Permission("nope"), nil},
	}
	for _, tt := range tests {
		if got := RolesWith(tt.p); !slices.Equal(got, tt.want) {
			t.Errorf("RolesWith(%s) = %v, want %v", tt.p, got, tt.want)
		}
	}
}
