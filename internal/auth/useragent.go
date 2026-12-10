package auth

import "strings"

// DeviceLabel names a browser from its User-Agent, like "Chrome on Mac", for
// the Account page's device list. It knows the common browsers and systems
// and says "Unknown browser" for the rest. The order of the checks matters:
// most browsers also claim to be Safari, and Chromium-based ones Chrome.
func DeviceLabel(ua string) string {
	browser, system := parseBrowser(ua), parseOS(ua)
	if system == "" {
		return browser
	}
	return browser + " on " + system
}

func parseBrowser(ua string) string {
	has := func(s string) bool { return strings.Contains(ua, s) }
	switch {
	case has("Edg/"), has("EdgA/"), has("EdgiOS/"):
		return "Edge"
	case has("OPR/"), has("OPT/"), has("OPiOS/"):
		return "Opera"
	case has("SamsungBrowser/"):
		return "Samsung Internet"
	case has("Firefox/"), has("FxiOS/"):
		return "Firefox"
	case has("Chromium/"):
		return "Chromium"
	case has("Chrome/"), has("CriOS/"):
		return "Chrome"
	case has("Safari/") && has("Version/"):
		return "Safari"
	case has("iPhone"), has("iPad"):
		// In-app browsers on iOS use Safari's engine without saying "Safari/".
		return "Safari"
	}
	return "Unknown browser"
}

func parseOS(ua string) string {
	has := func(s string) bool { return strings.Contains(ua, s) }
	switch {
	case has("iPhone"), has("iPod"):
		return "iPhone"
	case has("iPad"):
		return "iPad"
	case has("Android"):
		return "Android"
	case has("CrOS"):
		return "ChromeOS"
	case has("Windows"):
		return "Windows"
	case has("Macintosh"), has("Mac OS X"):
		return "Mac"
	case has("Linux"):
		return "Linux"
	}
	return ""
}
