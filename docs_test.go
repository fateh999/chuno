package chuno

import (
	"os"
	"regexp"
	"slices"
	"testing"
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
