// Package branding checks what a studio enters on the Branding page: the
// theme colour, the WhatsApp number and the logo file.
package branding

import (
	"bytes"
	"encoding/xml"
	"errors"
	"image/png"
	"io"
	"regexp"
	"strings"
	"unicode"
)

// DefaultColor is the design's theme colour.
const DefaultColor = "#9C2B5C"

var hexColor = regexp.MustCompile(`^#[0-9A-Fa-f]{6}$`)

// Color returns c as #RRGGBB in capitals, or false if it isn't one. The
// frontend builds the theme from it and keeps text readable (theme.ts).
func Color(c string) (string, bool) {
	c = strings.TrimSpace(c)
	if !hexColor.MatchString(c) {
		return "", false
	}
	return strings.ToUpper(c), true
}

// WhatsApp returns a phone number as + and digits (E.164: a country code and
// up to 15 digits), the form wa.me links need. Spaces, dashes, dots and
// brackets are dropped and a leading 00 becomes +. An empty number is
// allowed: then there is no "Message studio" button. Numbers without a
// country code are refused, because the family may be in another country.
func WhatsApp(s string) (string, bool) {
	var sb strings.Builder
	for _, r := range strings.TrimSpace(s) {
		switch {
		case r == ' ' || r == '-' || r == '.' || r == '(' || r == ')' || r == ' ':
		case r == '+' && sb.Len() == 0:
			sb.WriteRune(r)
		case r >= '0' && r <= '9':
			sb.WriteRune(r)
		default:
			return "", false
		}
	}
	n := sb.String()
	if n == "" {
		return "", true
	}
	if strings.HasPrefix(n, "00") {
		n = "+" + n[2:]
	}
	digits := strings.TrimPrefix(n, "+")
	if !strings.HasPrefix(n, "+") || len(digits) < 8 || len(digits) > 15 || digits[0] == '0' {
		return "", false
	}
	return n, true
}

// Logo types, by the file extension the server gives each upload.
const (
	TypePNG = "image/png"
	TypeSVG = "image/svg+xml"
)

// MaxLogoBytes is the largest logo file.
const MaxLogoBytes = 1 << 20

// ErrLogo is a file that isn't a usable logo.
var ErrLogo = errors.New("branding: not a PNG or a safe SVG")

// CheckLogo checks an uploaded logo's bytes against its type. PNGs must
// decode as PNG. SVGs must be plain drawings: no scripts, event handlers,
// embedded pages or links out. The app only ever shows a logo as an <img>,
// where an SVG can't run scripts anyway; this check covers someone opening
// the file on its own.
func CheckLogo(contentType string, data []byte) error {
	if len(data) == 0 || len(data) > MaxLogoBytes {
		return ErrLogo
	}
	switch contentType {
	case TypePNG:
		if _, err := png.DecodeConfig(bytes.NewReader(data)); err != nil {
			return ErrLogo
		}
		return nil
	case TypeSVG:
		return checkSVG(data)
	}
	return ErrLogo
}

// Elements that run code, load pages or hold HTML.
var unsafeElements = map[string]bool{
	"script": true, "foreignobject": true, "iframe": true, "embed": true, "object": true,
	"handler": true, "listener": true, "audio": true, "video": true,
}

func checkSVG(data []byte) error {
	d := xml.NewDecoder(bytes.NewReader(data))
	d.Strict = true
	root := true
	for {
		tok, err := d.Token()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return ErrLogo
		}
		switch t := tok.(type) {
		case xml.Directive:
			// A plain <!DOCTYPE svg ...> (design tools add one) is fine;
			// entity declarations are not.
			if dir := string(t); !strings.HasPrefix(dir, "DOCTYPE") || strings.ContainsAny(dir, "[<") {
				return ErrLogo
			}
		case xml.ProcInst:
			// Only the <?xml ...?> declaration, no stylesheets.
			if t.Target != "xml" {
				return ErrLogo
			}
		case xml.CharData:
			if unsafeText(string(t)) {
				return ErrLogo
			}
		case xml.StartElement:
			name := strings.ToLower(t.Name.Local)
			if (root && name != "svg") || unsafeElements[name] {
				return ErrLogo
			}
			root = false
			for _, a := range t.Attr {
				attr := strings.ToLower(a.Name.Local)
				if strings.HasPrefix(attr, "on") || unsafeText(a.Value) {
					return ErrLogo
				}
				if attr == "href" && !safeHref(a.Value) {
					return ErrLogo
				}
			}
		}
	}
	if root {
		return ErrLogo
	}
	return nil
}

// squash lowercases s and drops whitespace and control characters, which
// browsers ignore inside URLs ("java\tscript:").
func squash(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) || unicode.IsControl(r) {
			return -1
		}
		return unicode.ToLower(r)
	}, s)
}

func unsafeText(s string) bool {
	s = squash(s)
	return strings.Contains(s, "javascript:") || strings.Contains(s, "@import")
}

// safeHref allows links inside the file and embedded raster images.
func safeHref(v string) bool {
	v = squash(v)
	if strings.HasPrefix(v, "#") {
		return true
	}
	for _, p := range []string{"data:image/png", "data:image/jpeg", "data:image/gif", "data:image/webp"} {
		if strings.HasPrefix(v, p) {
			return true
		}
	}
	return false
}
