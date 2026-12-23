// Package config reads every install-wide setting from environment variables
// and validates them. A bad or missing value is reported as one error that
// names the variable, so the app can stop with a one-line message.
package config

import (
	"fmt"
	"net/mail"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/fateh999/chuno/internal/email"
	"github.com/fateh999/chuno/internal/storage"
	"github.com/fateh999/chuno/internal/updates"
)

// Config holds every install-wide setting. See .env.example for each one.
type Config struct {
	BaseURL     *url.URL
	DatabaseURL string
	DBSchema    string
	SecretKey   string

	S3 S3Config

	StorageSettingsEditable bool
	// EmailSettingsEditable: the owner may set the email service in the app.
	EmailSettingsEditable bool
	UpdateCheck           bool
	BackupsEnabled        bool
	SetupCodeEnabled      bool

	// These are 0 when there is no limit.
	MaxActiveGalleries int
	MaxStorageGB       int
	MaxLinkExpiryDays  int

	TrustedProxy bool
	SiteNotice   string

	// Email is off when it has no API key. Everything else works without it.
	Email EmailConfig

	// ReleasesAPI is where the update check asks for the latest release:
	// GitHub's API, unless DEV_RELEASES_API points it at a fake one for
	// development and demos. Not an install setting.
	ReleasesAPI string
}

// S3Config is photo storage set at install. It is empty when storage will be
// set in the app instead.
type S3Config struct {
	Endpoint        string
	Bucket          string
	AccessKeyID     string
	SecretAccessKey string
	Prefix          string
}

// EmailConfig sends notifications with Resend's API, or a service that
// answers the same calls.
type EmailConfig struct {
	APIKey string
	// API is the service's address, Resend's unless set.
	API  string
	From string
}

// On reports whether email is set up.
func (e EmailConfig) On() bool { return e.APIKey != "" }

// Configured reports whether storage was set with environment variables.
func (s S3Config) Configured() bool { return s.Endpoint != "" }

// MinSecretKeyLength is the shortest SECRET_KEY we accept.
const MinSecretKeyLength = 32

var schemaName = regexp.MustCompile(`^[a-z_][a-z0-9_]{0,62}$`)

// Load reads settings with getenv (os.Getenv in production) and validates
// them. It returns the first problem found.
func Load(getenv func(string) string) (*Config, error) {
	p := parser{getenv: getenv}
	c := &Config{
		BaseURL:     p.baseURL("BASE_URL"),
		DatabaseURL: p.databaseURL("DATABASE_URL"),
		DBSchema:    p.schema("DB_SCHEMA", "public"),
		SecretKey:   p.secretKey("SECRET_KEY"),
		S3:          p.s3(),

		StorageSettingsEditable: p.boolean("STORAGE_SETTINGS_EDITABLE", true),
		EmailSettingsEditable:   p.boolean("EMAIL_SETTINGS_EDITABLE", true),
		UpdateCheck:             p.boolean("UPDATE_CHECK", true),
		BackupsEnabled:          p.boolean("BACKUPS_ENABLED", true),
		SetupCodeEnabled:        p.boolean("SETUP_CODE_ENABLED", true),

		MaxActiveGalleries: p.limit("MAX_ACTIVE_GALLERIES"),
		MaxStorageGB:       p.limit("MAX_STORAGE_GB"),
		MaxLinkExpiryDays:  p.limit("MAX_LINK_EXPIRY_DAYS"),

		TrustedProxy: p.boolean("TRUSTED_PROXY", false),
		SiteNotice:   p.get("SITE_NOTICE"),
		Email:        p.email(),

		ReleasesAPI: p.address("DEV_RELEASES_API", updates.DefaultAPI),
	}
	if p.err != nil {
		return nil, p.err
	}
	return c, nil
}

// parser keeps only the first error, so the message stays one line.
type parser struct {
	getenv func(string) string
	err    error
}

func (p *parser) get(name string) string { return strings.TrimSpace(p.getenv(name)) }

func (p *parser) fail(format string, args ...any) {
	if p.err == nil {
		p.err = fmt.Errorf(format, args...)
	}
}

func (p *parser) required(name string) string {
	v := p.get(name)
	if v == "" {
		p.fail("%s is required", name)
	}
	return v
}

func (p *parser) baseURL(name string) *url.URL {
	v := p.required(name)
	if v == "" {
		return nil
	}
	u, err := url.Parse(v)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		p.fail("%s must be a full http or https address, like https://photos.example.com", name)
		return nil
	}
	if (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" {
		p.fail("%s must not have a path, query or fragment", name)
		return nil
	}
	u.Path = ""
	return u
}

// address reads an optional http or https address with no query, or def.
func (p *parser) address(name, def string) string {
	v := p.get(name)
	if v == "" {
		return def
	}
	u, err := url.Parse(v)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.RawQuery != "" || u.Fragment != "" {
		p.fail("%s must be a full http or https address with no query, got %q", name, v)
		return def
	}
	return strings.TrimRight(v, "/")
}

// email reads the email settings. Without RESEND_API_KEY email is off and
// the others don't matter.
func (p *parser) email() EmailConfig {
	e := EmailConfig{APIKey: p.get("RESEND_API_KEY"), API: p.address("RESEND_BASE_URL", email.DefaultAPI), From: p.get("EMAIL_FROM")}
	if e.APIKey == "" {
		return EmailConfig{API: e.API}
	}
	if e.From == "" {
		p.fail("EMAIL_FROM is required with RESEND_API_KEY, like Studio <photos@example.com>")
	} else if _, err := mail.ParseAddress(e.From); err != nil {
		p.fail("EMAIL_FROM must be an email address, like Studio <photos@example.com>, got %q", e.From)
	}
	return e
}

func (p *parser) databaseURL(name string) string {
	v := p.required(name)
	if v == "" {
		return ""
	}
	// pgx accepts a URL or a key=value string.
	if strings.Contains(v, "://") {
		u, err := url.Parse(v)
		if err != nil || (u.Scheme != "postgres" && u.Scheme != "postgresql") {
			p.fail("%s must start with postgres:// or postgresql://", name)
		}
	} else if !strings.Contains(v, "=") {
		p.fail("%s must be a postgres:// address or key=value settings", name)
	}
	return v
}

func (p *parser) schema(name, def string) string {
	v := p.get(name)
	if v == "" {
		return def
	}
	if !schemaName.MatchString(v) {
		p.fail("%s must be lowercase letters, digits or _ (up to 63), got %q", name, v)
	}
	return v
}

func (p *parser) secretKey(name string) string {
	v := p.required(name)
	if v != "" && len(v) < MinSecretKeyLength {
		p.fail("%s must be at least %d characters (try: openssl rand -hex 32)", name, MinSecretKeyLength)
	}
	return v
}

func (p *parser) boolean(name string, def bool) bool {
	v := p.get(name)
	if v == "" {
		return def
	}
	b, err := strconv.ParseBool(v)
	if err != nil {
		p.fail("%s must be true or false, got %q", name, v)
		return def
	}
	return b
}

func (p *parser) limit(name string) int {
	v := p.get(name)
	if v == "" {
		return 0
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 1 {
		p.fail("%s must be a whole number above 0, or empty for no limit, got %q", name, v)
		return 0
	}
	return n
}

func (p *parser) s3() S3Config {
	names := []string{"S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"}
	vals := make([]string, len(names))
	var missing []string
	for i, n := range names {
		vals[i] = p.get(n)
		if vals[i] == "" {
			missing = append(missing, n)
		}
	}
	if len(missing) > 0 && len(missing) < len(names) {
		p.fail("S3 storage needs all four S3_ variables or none; missing %s", strings.Join(missing, ", "))
	}
	if vals[0] != "" {
		endpoint, err := storage.CheckEndpoint(vals[0])
		if err != nil {
			p.fail("S3_ENDPOINT must be a full http or https address with no path (the bucket goes in S3_BUCKET)")
		}
		vals[0] = endpoint
	}
	if vals[1] != "" && storage.CheckBucketName(vals[1]) != nil {
		p.fail("S3_BUCKET must be 3 to 63 lowercase letters, digits, dots or dashes, got %q", vals[1])
	}
	prefix := strings.Trim(p.get("STORAGE_PREFIX"), "/")
	for _, part := range strings.Split(prefix, "/") {
		if part == "." || part == ".." {
			p.fail("STORAGE_PREFIX must not contain . or .. folders")
			break
		}
	}
	return S3Config{
		Endpoint:        vals[0],
		Bucket:          vals[1],
		AccessKeyID:     vals[2],
		SecretAccessKey: vals[3],
		Prefix:          prefix,
	}
}
