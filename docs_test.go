package chuno

import (
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"unicode"
)

// The settings reference (docs/settings.md) and .env.example list the same
// variables, and every variable the app reads is in .env.example. These
// tests fail when one of them changes without the others.

// envName is a variable set in .env.example, commented out or not:
// "BASE_URL=..." or "# TEST_DATABASE_URL=...".
var envName = regexp.MustCompile(`(?m)^#?\s*([A-Z][A-Z0-9_]*)=`)

// docRow is a variable's row in a docs/settings.md table: "| `BASE_URL` |".
var docRow = regexp.MustCompile("(?m)^\\| `([A-Z][A-Z0-9_]*)` \\|")

// configName is a variable name in internal/config: p.boolean("UPDATE_CHECK", …).
var configName = regexp.MustCompile(`"([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)"`)

func namesIn(t *testing.T, file string, re *regexp.Regexp) []string {
	t.Helper()
	b, err := os.ReadFile(file) //nolint:gosec // G304: a file in this repository, named by the test
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, m := range re.FindAllStringSubmatch(string(b), -1) {
		if !slices.Contains(names, m[1]) {
			names = append(names, m[1])
		}
	}
	if len(names) == 0 {
		t.Fatalf("no variables found in %s", file)
	}
	return names
}

func TestSettingsDocMatchesEnvExample(t *testing.T) {
	env := namesIn(t, ".env.example", envName)
	doc := namesIn(t, "docs/settings.md", docRow)
	for _, n := range env {
		if !slices.Contains(doc, n) {
			t.Errorf("%s is in .env.example but has no row in docs/settings.md", n)
		}
	}
	for _, n := range doc {
		if !slices.Contains(env, n) {
			t.Errorf("%s has a row in docs/settings.md but is not in .env.example", n)
		}
	}
}

func TestEnvExampleHasEveryConfigVariable(t *testing.T) {
	env := namesIn(t, ".env.example", envName)
	for _, n := range namesIn(t, "internal/config/config.go", configName) {
		if !slices.Contains(env, n) {
			t.Errorf("internal/config reads %s, but .env.example doesn't list it", n)
		}
	}
}

// Every link in the Markdown docs points at a file that exists and, with a
// #fragment, at a heading in it. Outside links must be well-formed http or
// https addresses; they are not fetched.

// mdLink is the target of a Markdown link or image: [text](target).
var mdLink = regexp.MustCompile(`\]\(([^)\s]+)(?:\s+"[^"]*")?\)`)

// htmlLink is the target of an HTML src or href attribute.
var htmlLink = regexp.MustCompile(`(?:src|href)="([^"]+)"`)

// heading is a Markdown heading line.
var heading = regexp.MustCompile(`^#{1,6}\s+(.+?)\s*#*\s*$`)

// inlineCode is a code span, where link syntax is only text.
var inlineCode = regexp.MustCompile("`[^`]*`")

// headingLink is a link inside a heading; the anchor uses only its text.
var headingLink = regexp.MustCompile(`\[([^\]]*)\]\([^)]*\)`)

// docFiles are the Markdown files whose links are checked.
func docFiles(t *testing.T) []string {
	t.Helper()
	var files []string
	for _, pattern := range []string{"*.md", "docs/*.md"} {
		m, err := filepath.Glob(pattern)
		if err != nil {
			t.Fatal(err)
		}
		files = append(files, m...)
	}
	return files
}

// proseLines returns the file's lines outside fenced code blocks.
func proseLines(t *testing.T, file string) []string {
	t.Helper()
	b, err := os.ReadFile(file) //nolint:gosec // G304: a file in this repository, named by the test
	if err != nil {
		t.Fatal(err)
	}
	var lines []string
	fenced := false
	for _, line := range strings.Split(string(b), "\n") {
		if strings.HasPrefix(strings.TrimSpace(line), "```") {
			fenced = !fenced
			continue
		}
		if !fenced {
			lines = append(lines, line)
		}
	}
	return lines
}

// anchorsIn returns the #fragments GitHub makes for the file's headings.
func anchorsIn(t *testing.T, file string) map[string]bool {
	t.Helper()
	anchors := map[string]bool{}
	seen := map[string]int{}
	for _, line := range proseLines(t, file) {
		m := heading.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		slug := slugOf(m[1])
		if n := seen[slug]; n > 0 {
			anchors[fmt.Sprintf("%s-%d", slug, n)] = true
		} else {
			anchors[slug] = true
		}
		seen[slug]++
	}
	return anchors
}

// slugOf is GitHub's anchor for a heading: the text without link targets
// and formatting, lowercased, punctuation dropped, spaces as dashes.
func slugOf(text string) string {
	text = headingLink.ReplaceAllString(text, "$1")
	var b strings.Builder
	for _, r := range strings.ToLower(text) {
		switch {
		case r == ' ':
			b.WriteRune('-')
		case r == '-' || r == '_' || unicode.IsLetter(r) || unicode.IsDigit(r):
			b.WriteRune(r)
		}
	}
	return b.String()
}

func TestSlugOf(t *testing.T) {
	for text, want := range map[string]string{
		"1. Set up the bucket":         "1-set-up-the-bucket",
		"First run: the setup code":    "first-run-the-setup-code",
		"Your own server (VPS)":        "your-own-server-vps",
		"`BASE_URL` and **more**":      "base_url-and-more",
		"See [Deploy](docs/deploy.md)": "see-deploy",
	} {
		if got := slugOf(text); got != want {
			t.Errorf("slugOf(%q) = %q, want %q", text, got, want)
		}
	}
}

func TestDocLinks(t *testing.T) {
	files := docFiles(t)
	if !slices.Contains(files, "README.md") || !slices.Contains(files, filepath.Join("docs", "settings.md")) {
		t.Fatalf("expected README.md and docs/*.md, found %v", files)
	}
	anchors := map[string]map[string]bool{}
	anchorsOf := func(file string) map[string]bool {
		if anchors[file] == nil {
			anchors[file] = anchorsIn(t, file)
		}
		return anchors[file]
	}
	checked := 0
	for _, file := range files {
		for _, line := range proseLines(t, file) {
			line = inlineCode.ReplaceAllString(line, "")
			for _, re := range []*regexp.Regexp{mdLink, htmlLink} {
				for _, m := range re.FindAllStringSubmatch(line, -1) {
					checked++
					if msg := checkLink(file, m[1], anchorsOf); msg != "" {
						t.Errorf("%s: link %s: %s", file, m[1], msg)
					}
				}
			}
		}
	}
	t.Logf("checked %d links in %d files", checked, len(files))
}

// checkLink returns what's wrong with a link from file, or "".
func checkLink(file, target string, anchorsOf func(string) map[string]bool) string {
	if strings.HasPrefix(target, "http://") || strings.HasPrefix(target, "https://") {
		u, err := url.Parse(target)
		if err != nil || u.Host == "" || strings.ContainsAny(target, " <>") {
			return "not a well-formed address"
		}
		return ""
	}
	if strings.HasPrefix(target, "mailto:") {
		return ""
	}
	path, fragment, _ := strings.Cut(target, "#")
	dest := file
	if path != "" {
		dest = filepath.Join(filepath.Dir(file), path)
		if _, err := os.Stat(dest); err != nil {
			return "no such file"
		}
	}
	if fragment == "" {
		if path == "" {
			return "empty link"
		}
		return ""
	}
	if !strings.HasSuffix(dest, ".md") {
		return "a #fragment on a file that isn't Markdown"
	}
	if !anchorsOf(dest)[fragment] {
		return "no heading for #" + fragment + " in " + dest
	}
	return ""
}
