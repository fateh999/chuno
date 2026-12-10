package branding

import (
	"bytes"
	"image"
	"image/png"
	"strings"
	"testing"
)

func TestColor(t *testing.T) {
	for in, want := range map[string]string{"#9c2b5c": "#9C2B5C", " #FFFF00 ": "#FFFF00", "#000000": "#000000"} {
		if got, ok := Color(in); !ok || got != want {
			t.Errorf("Color(%q) = %q, %v", in, got, ok)
		}
	}
	for _, in := range []string{"", "red", "#fff", "#12345g", "9C2B5C", "#9C2B5C;"} {
		if _, ok := Color(in); ok {
			t.Errorf("Color(%q) accepted", in)
		}
	}
}

func TestWhatsApp(t *testing.T) {
	good := map[string]string{
		"":                  "",
		"+91 98765 43210":   "+919876543210",
		"+1 (415) 555-0100": "+14155550100",
		"0044 20 7946 0958": "+442079460958",
		"+971.50.123.4567":  "+971501234567",
	}
	for in, want := range good {
		if got, ok := WhatsApp(in); !ok || got != want {
			t.Errorf("WhatsApp(%q) = %q, %v; want %q", in, got, ok, want)
		}
	}
	bad := []string{
		"98765 43210",          // no country code
		"+91 98765 4321O",      // a letter
		"+1234567",             // too short
		"+1234567890123456",    // too long for E.164
		"+0 98765 43210",       // country codes don't start with 0
		"+91 98765+43210",      // + in the middle
		"https://wa.me/919876", // a link
	}
	for _, in := range bad {
		if got, ok := WhatsApp(in); ok {
			t.Errorf("WhatsApp(%q) = %q, accepted", in, got)
		}
	}
}

func pngBytes(t *testing.T) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 4, 4))); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestCheckLogoPNG(t *testing.T) {
	p := pngBytes(t)
	if err := CheckLogo(TypePNG, p); err != nil {
		t.Errorf("good PNG: %v", err)
	}
	if CheckLogo(TypePNG, []byte("<svg/>")) == nil {
		t.Error("an SVG passed as PNG")
	}
	if CheckLogo(TypeSVG, p) == nil {
		t.Error("a PNG passed as SVG")
	}
	if CheckLogo("image/jpeg", p) == nil || CheckLogo(TypePNG, nil) == nil {
		t.Error("wrong type or empty file accepted")
	}
	if CheckLogo(TypePNG, append(p, make([]byte, MaxLogoBytes)...)) == nil {
		t.Error("oversized file accepted")
	}
}

func TestCheckLogoSVG(t *testing.T) {
	good := []string{
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="#9C2B5C"/></svg>`,
		`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><defs><path id="a" d="M0 0h1v1z"/></defs>
<use xlink:href="#a"/><style>.x{fill:red}</style><image href="data:image/png;base64,AAAA"/></svg>`,
	}
	for _, s := range good {
		if err := CheckLogo(TypeSVG, []byte(s)); err != nil {
			t.Errorf("good SVG refused: %v\n%s", err, s)
		}
	}
	bad := map[string]string{
		"script":         `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`,
		"SCRIPT case":    `<svg xmlns="http://www.w3.org/2000/svg"><SCRIPT>alert(1)</SCRIPT></svg>`,
		"onload":         `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>`,
		"onclick inner":  `<svg xmlns="http://www.w3.org/2000/svg"><rect onClick="alert(1)"/></svg>`,
		"foreignObject":  `<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><p>hi</p></foreignObject></svg>`,
		"js href":        `<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:alert(1)"><rect/></a></svg>`,
		"js tab href":    "<svg xmlns=\"http://www.w3.org/2000/svg\"><a href=\"java&#x09;script:alert(1)\"><rect/></a></svg>",
		"animate to js":  `<svg xmlns="http://www.w3.org/2000/svg"><a><set attributeName="href" to="javascript:alert(1)"/></a></svg>`,
		"external use":   `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="https://evil.example/x.svg#a"/></svg>`,
		"external image": `<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/track.png"/></svg>`,
		"entity":         `<!DOCTYPE svg [<!ENTITY a "aaaa">]><svg xmlns="http://www.w3.org/2000/svg">&a;</svg>`,
		"stylesheet":     `<?xml-stylesheet href="https://evil.example/x.css"?><svg xmlns="http://www.w3.org/2000/svg"/>`,
		"css import":     `<svg xmlns="http://www.w3.org/2000/svg"><style>@import url(https://evil.example/x.css);</style></svg>`,
		"html root":      `<html><body><script>alert(1)</script></body></html>`,
		"not xml":        `<svg><rect></svg>`,
		"empty":          ``,
		"text only":      `just text`,
	}
	for name, s := range bad {
		if CheckLogo(TypeSVG, []byte(s)) == nil {
			t.Errorf("%s: unsafe SVG accepted: %s", name, s)
		}
	}
	if CheckLogo(TypeSVG, []byte(`<svg xmlns="http://www.w3.org/2000/svg">`+strings.Repeat(" ", MaxLogoBytes)+`</svg>`)) == nil {
		t.Error("oversized SVG accepted")
	}
}
