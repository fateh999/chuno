package updates

import (
	"slices"
	"testing"
)

func TestParse(t *testing.T) {
	tests := []struct {
		in   string
		want Version
		ok   bool
	}{
		{"v1.4.0", Version{1, 4, 0, nil}, true},
		{"1.4.0", Version{1, 4, 0, nil}, true},
		{"v10.20.30", Version{10, 20, 30, nil}, true},
		{"v1.5.0-rc.1", Version{1, 5, 0, []string{"rc", "1"}}, true},
		{"v1.5.0+build.7", Version{1, 5, 0, nil}, true},
		{"v1.4.0-3-gabc1234", Version{1, 4, 0, []string{"3-gabc1234"}}, true},
		{"dev", Version{}, false},
		{"", Version{}, false},
		{"abc1234", Version{}, false},
		{"v1.4", Version{}, false},
		{"v01.4.0", Version{}, false},
		{"1.4.0.1", Version{}, false},
		{"V1.4.0", Version{}, false},
		{"v1.4.0-", Version{}, false},
		{"v99999999999999999999.0.0", Version{}, false},
	}
	for _, tt := range tests {
		got, ok := Parse(tt.in)
		if ok != tt.ok || got.Major != tt.want.Major || got.Minor != tt.want.Minor || got.Patch != tt.want.Patch || !slices.Equal(got.Pre, tt.want.Pre) {
			t.Errorf("Parse(%q) = %+v, %v; want %+v, %v", tt.in, got, ok, tt.want, tt.ok)
		}
	}
}

func TestString(t *testing.T) {
	for in, want := range map[string]string{"v1.4.0": "1.4.0", "1.5.0-rc.1": "1.5.0-rc.1", "v2.0.0+meta": "2.0.0"} {
		v, _ := Parse(in)
		if got := v.String(); got != want {
			t.Errorf("Parse(%q).String() = %q, want %q", in, got, want)
		}
	}
}

func TestCompare(t *testing.T) {
	// Each is older than the next (semver.org's precedence example, and more).
	order := []string{
		"0.9.9", "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta",
		"1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0", "1.0.1", "1.2.0", "1.10.0", "2.0.0",
	}
	for i, a := range order {
		for j, b := range order {
			va, _ := Parse(a)
			vb, _ := Parse(b)
			want := cmpInt(i, j)
			if got := va.Compare(vb); got != want {
				t.Errorf("%s vs %s = %d, want %d", a, b, got, want)
			}
		}
	}
	a, _ := Parse("v1.4.0+one")
	b, _ := Parse("1.4.0+two")
	if a.Compare(b) != 0 {
		t.Error("build metadata should not count")
	}
}

func TestNewer(t *testing.T) {
	tests := []struct {
		latest, current string
		want            bool
	}{
		{"v1.4.0", "v1.3.2", true},
		{"v1.4.0", "1.3.2", true},
		{"v1.3.10", "v1.3.9", true},
		{"v2.0.0", "v1.99.99", true},
		{"v1.4.0", "v1.4.0", false},
		{"v1.3.0", "v1.4.0", false},
		// A pre-release is older than its release.
		{"v1.5.0", "v1.5.0-rc.1", true},
		{"v1.4.0", "v1.5.0-rc.1", false},
		// Builds that aren't releases never get a notice.
		{"v1.4.0", "dev", false},
		{"v1.4.0", "", false},
		{"v1.4.0", "abc1234", false},
		{"v1.4.0", "v1.3.2-3-gabc1234", false},
		{"v1.4.0", "v1.3.2-dirty", false},
		{"v1.4.0", "v1.3.2-3-gabc1234-dirty", false},
		// A latest that isn't a version.
		{"nightly", "v1.3.2", false},
	}
	for _, tt := range tests {
		if got := Newer(tt.latest, tt.current); got != tt.want {
			t.Errorf("Newer(%q, %q) = %v, want %v", tt.latest, tt.current, got, tt.want)
		}
	}
}
