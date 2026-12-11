package updates

import (
	"regexp"
	"strconv"
	"strings"
)

// Version is a semantic version (semver.org): MAJOR.MINOR.PATCH with an
// optional pre-release part. Build metadata (+...) is dropped, as semver
// says it doesn't count when comparing.
type Version struct {
	Major, Minor, Patch int
	// Pre is the pre-release part split at dots, like ["rc", "1"]. Empty for
	// a release.
	Pre []string
}

var semverRE = regexp.MustCompile(`^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$`)

// Parse reads a version like v1.4.0, 1.4.0 or v1.5.0-rc.1. It reports false
// for anything else, like "dev" or a commit hash.
func Parse(s string) (Version, bool) {
	m := semverRE.FindStringSubmatch(strings.TrimSpace(s))
	if m == nil {
		return Version{}, false
	}
	var v Version
	var err error
	for i, p := range []*int{&v.Major, &v.Minor, &v.Patch} {
		if *p, err = strconv.Atoi(m[i+1]); err != nil {
			return Version{}, false // too big for an int
		}
	}
	if m[4] != "" {
		v.Pre = strings.Split(m[4], ".")
	}
	return v, true
}

// String is the version without a leading v, as the banner shows it.
func (v Version) String() string {
	s := strconv.Itoa(v.Major) + "." + strconv.Itoa(v.Minor) + "." + strconv.Itoa(v.Patch)
	if len(v.Pre) > 0 {
		s += "-" + strings.Join(v.Pre, ".")
	}
	return s
}

// Compare returns -1, 0 or +1 as v is older than, the same as, or newer
// than w, by semver precedence: a pre-release comes before its release.
func (v Version) Compare(w Version) int {
	for _, d := range [][2]int{{v.Major, w.Major}, {v.Minor, w.Minor}, {v.Patch, w.Patch}} {
		if c := cmpInt(d[0], d[1]); c != 0 {
			return c
		}
	}
	switch {
	case len(v.Pre) == 0 && len(w.Pre) == 0:
		return 0
	case len(v.Pre) == 0:
		return 1
	case len(w.Pre) == 0:
		return -1
	}
	for i := 0; i < len(v.Pre) && i < len(w.Pre); i++ {
		if c := cmpIdent(v.Pre[i], w.Pre[i]); c != 0 {
			return c
		}
	}
	return cmpInt(len(v.Pre), len(w.Pre))
}

// cmpIdent compares pre-release identifiers: numbers by value, numbers
// before words, words in ASCII order.
func cmpIdent(a, b string) int {
	na, aNum := number(a)
	nb, bNum := number(b)
	switch {
	case aNum && bNum:
		return cmpInt(na, nb)
	case aNum:
		return -1
	case bNum:
		return 1
	}
	return strings.Compare(a, b)
}

func number(s string) (int, bool) {
	for _, r := range s {
		if r < '0' || r > '9' {
			return 0, false
		}
	}
	n, err := strconv.Atoi(s)
	return n, err == nil
}

func cmpInt(a, b int) int {
	switch {
	case a < b:
		return -1
	case a > b:
		return 1
	}
	return 0
}

// gitBuild matches the part `git describe` adds after a tag for a build
// that isn't the tagged commit: v1.4.0-3-gabc1234, v1.4.0-dirty.
var gitBuild = regexp.MustCompile(`^(\d+-g[0-9a-f]+(-dirty)?|dirty)$`)

// Running parses the running app's version. It reports false for builds
// that aren't a release or pre-release: "dev" (no -ldflags), a bare commit
// hash, or a `git describe` build made after a tag (v1.4.0-3-gabc1234,
// v1.4.0-dirty). Those never show an update notice: they are local builds,
// and comparing them with releases would only guess.
func Running(s string) (Version, bool) {
	v, ok := Parse(s)
	if !ok || gitBuild.MatchString(strings.Join(v.Pre, ".")) {
		return Version{}, false
	}
	return v, true
}

// Newer reports whether release latest is newer than the running version
// current. It is false when either can't be compared (see Running).
func Newer(latest, current string) bool {
	l, ok := Parse(latest)
	if !ok {
		return false
	}
	c, ok := Running(current)
	if !ok {
		return false
	}
	return l.Compare(c) > 0
}
