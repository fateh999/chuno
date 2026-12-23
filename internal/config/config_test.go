package config

import (
	"strings"
	"testing"
)

const testSecret = "0123456789abcdef0123456789abcdef"

func env(overrides map[string]string) func(string) string {
	base := map[string]string{
		"BASE_URL":     "https://photos.example.com",
		"DATABASE_URL": "postgres://chuno:chuno@localhost:5432/chuno",
		"SECRET_KEY":   testSecret,
	}
	for k, v := range overrides {
		base[k] = v
	}
	return func(k string) string { return base[k] }
}

func TestDefaults(t *testing.T) {
	c, err := Load(env(nil))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if got := c.BaseURL.String(); got != "https://photos.example.com" {
		t.Errorf("BaseURL = %q", got)
	}
	if c.DBSchema != "public" {
		t.Errorf("DBSchema = %q, want public", c.DBSchema)
	}
	if !c.StorageSettingsEditable || !c.UpdateCheck || !c.BackupsEnabled || !c.SetupCodeEnabled {
		t.Errorf("switches should default to true: %+v", c)
	}
	if c.TrustedProxy {
		t.Error("TrustedProxy should default to false")
	}
	if c.MaxActiveGalleries != 0 || c.MaxStorageGB != 0 || c.MaxLinkExpiryDays != 0 {
		t.Errorf("limits should default to none: %d, %d, %d", c.MaxActiveGalleries, c.MaxStorageGB, c.MaxLinkExpiryDays)
	}
	if c.S3.Configured() {
		t.Error("S3 should not be configured")
	}
	if c.SiteNotice != "" || c.S3.Prefix != "" {
		t.Errorf("SiteNotice/Prefix should be empty")
	}
	if c.ReleasesAPI != "https://api.github.com" {
		t.Errorf("ReleasesAPI = %q, want GitHub's", c.ReleasesAPI)
	}
	if !c.EmailSettingsEditable {
		t.Error("EmailSettingsEditable should default to true")
	}
	if c.Email.On() || c.Email.API != "https://api.resend.com" {
		t.Errorf("Email = %+v, want off", c.Email)
	}
}

func TestEmail(t *testing.T) {
	c, err := Load(env(map[string]string{"RESEND_API_KEY": "re_x", "EMAIL_FROM": "Marigold <photos@example.com>", "RESEND_BASE_URL": "http://localhost:3000/api/resend/"}))
	if err != nil {
		t.Fatal(err)
	}
	if !c.Email.On() || c.Email.From != "Marigold <photos@example.com>" || c.Email.API != "http://localhost:3000/api/resend" {
		t.Errorf("Email = %+v", c.Email)
	}
	// Without a key, a sender address alone turns nothing on.
	if c, err := Load(env(map[string]string{"EMAIL_FROM": "photos@example.com"})); err != nil || c.Email.On() {
		t.Errorf("EMAIL_FROM alone = %+v, %v", c, err)
	}
}

func TestAllSet(t *testing.T) {
	c, err := Load(env(map[string]string{
		"BASE_URL":                  "http://localhost:5173/",
		"DB_SCHEMA":                 "studio_42",
		"S3_ENDPOINT":               "http://localhost:9000/",
		"S3_BUCKET":                 "chuno-dev",
		"S3_ACCESS_KEY_ID":          "key",
		"S3_SECRET_ACCESS_KEY":      "secret",
		"STORAGE_PREFIX":            "/studio/a/",
		"STORAGE_SETTINGS_EDITABLE": "false",
		"UPDATE_CHECK":              "0",
		"BACKUPS_ENABLED":           "FALSE",
		"SETUP_CODE_ENABLED":        "false",
		"MAX_ACTIVE_GALLERIES":      "10",
		"MAX_STORAGE_GB":            " 50 ",
		"MAX_LINK_EXPIRY_DAYS":      "30",
		"TRUSTED_PROXY":             "true",
		"SITE_NOTICE":               "Maintenance tonight",
		"DEV_RELEASES_API":          "http://127.0.0.1:9999/",
	}))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if got := c.BaseURL.String(); got != "http://localhost:5173" {
		t.Errorf("BaseURL = %q, want trailing slash removed", got)
	}
	if c.DBSchema != "studio_42" {
		t.Errorf("DBSchema = %q", c.DBSchema)
	}
	want := S3Config{Endpoint: "http://localhost:9000", Bucket: "chuno-dev", AccessKeyID: "key", SecretAccessKey: "secret", Prefix: "studio/a"}
	if c.S3 != want {
		t.Errorf("S3 = %+v, want %+v", c.S3, want)
	}
	if c.StorageSettingsEditable || c.UpdateCheck || c.BackupsEnabled || c.SetupCodeEnabled {
		t.Errorf("switches should be false: %+v", c)
	}
	if c.MaxActiveGalleries != 10 || c.MaxStorageGB != 50 || c.MaxLinkExpiryDays != 30 {
		t.Errorf("limits = %d, %d, %d", c.MaxActiveGalleries, c.MaxStorageGB, c.MaxLinkExpiryDays)
	}
	if !c.TrustedProxy || c.SiteNotice != "Maintenance tonight" {
		t.Errorf("TrustedProxy/SiteNotice wrong: %+v", c)
	}
	if c.ReleasesAPI != "http://127.0.0.1:9999" {
		t.Errorf("ReleasesAPI = %q", c.ReleasesAPI)
	}
}

func TestDatabaseURLKeyValue(t *testing.T) {
	if _, err := Load(env(map[string]string{"DATABASE_URL": "host=localhost user=chuno dbname=chuno"})); err != nil {
		t.Fatalf("key=value DSN should be accepted: %v", err)
	}
}

func TestBadValues(t *testing.T) {
	tests := []struct {
		name string
		env  map[string]string
		want string
	}{
		{"missing BASE_URL", map[string]string{"BASE_URL": ""}, "BASE_URL is required"},
		{"blank BASE_URL", map[string]string{"BASE_URL": "   "}, "BASE_URL is required"},
		{"missing DATABASE_URL", map[string]string{"DATABASE_URL": ""}, "DATABASE_URL is required"},
		{"missing SECRET_KEY", map[string]string{"SECRET_KEY": ""}, "SECRET_KEY is required"},
		{"BASE_URL no scheme", map[string]string{"BASE_URL": "photos.example.com"}, "BASE_URL must be a full http or https address"},
		{"BASE_URL ftp", map[string]string{"BASE_URL": "ftp://example.com"}, "BASE_URL must be a full http or https address"},
		{"BASE_URL path", map[string]string{"BASE_URL": "https://example.com/chuno"}, "BASE_URL must not have a path"},
		{"DATABASE_URL mysql", map[string]string{"DATABASE_URL": "mysql://x@y/z"}, "DATABASE_URL must start with postgres://"},
		{"DATABASE_URL junk", map[string]string{"DATABASE_URL": "nonsense"}, "DATABASE_URL must be a postgres:// address"},
		{"short SECRET_KEY", map[string]string{"SECRET_KEY": "short"}, "SECRET_KEY must be at least 32 characters"},
		{"bad schema", map[string]string{"DB_SCHEMA": "Studio-1"}, "DB_SCHEMA must be lowercase"},
		{"schema injection", map[string]string{"DB_SCHEMA": "public; drop"}, "DB_SCHEMA must be lowercase"},
		{"bad bool", map[string]string{"UPDATE_CHECK": "yes"}, `UPDATE_CHECK must be true or false, got "yes"`},
		{"bad proxy bool", map[string]string{"TRUSTED_PROXY": "maybe"}, "TRUSTED_PROXY must be true or false"},
		{"zero limit", map[string]string{"MAX_ACTIVE_GALLERIES": "0"}, "MAX_ACTIVE_GALLERIES must be a whole number above 0"},
		{"negative limit", map[string]string{"MAX_STORAGE_GB": "-5"}, "MAX_STORAGE_GB must be a whole number above 0"},
		{"text limit", map[string]string{"MAX_STORAGE_GB": "lots"}, "MAX_STORAGE_GB must be a whole number above 0"},
		{"partial S3", map[string]string{"S3_ENDPOINT": "https://x.r2.cloudflarestorage.com", "S3_BUCKET": "b"}, "missing S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY"},
		{"bad S3 endpoint", map[string]string{"S3_ENDPOINT": "x.r2", "S3_BUCKET": "b", "S3_ACCESS_KEY_ID": "k", "S3_SECRET_ACCESS_KEY": "s"}, "S3_ENDPOINT must be a full http or https address"},
		{"S3 endpoint with bucket", map[string]string{"S3_ENDPOINT": "https://x.r2.cloudflarestorage.com/photos", "S3_BUCKET": "photos", "S3_ACCESS_KEY_ID": "k", "S3_SECRET_ACCESS_KEY": "s"}, "with no path (the bucket goes in S3_BUCKET)"},
		{"bad S3 bucket", map[string]string{"S3_ENDPOINT": "https://x.r2.cloudflarestorage.com", "S3_BUCKET": "My_Photos", "S3_ACCESS_KEY_ID": "k", "S3_SECRET_ACCESS_KEY": "s"}, `S3_BUCKET must be 3 to 63 lowercase letters, digits, dots or dashes, got "My_Photos"`},
		{"bad releases API", map[string]string{"DEV_RELEASES_API": "localhost:9999"}, "DEV_RELEASES_API must be a full http or https address"},
		{"prefix dots", map[string]string{"STORAGE_PREFIX": "a/../b"}, "STORAGE_PREFIX must not contain"},
		{"email key alone", map[string]string{"RESEND_API_KEY": "re_x"}, "EMAIL_FROM is required with RESEND_API_KEY"},
		{"bad email from", map[string]string{"RESEND_API_KEY": "re_x", "EMAIL_FROM": "photos"}, `EMAIL_FROM must be an email address, like Studio <photos@example.com>, got "photos"`},
		{"bad email API", map[string]string{"RESEND_BASE_URL": "api.resend.com"}, "RESEND_BASE_URL must be a full http or https address"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := Load(env(tt.env))
			if err == nil {
				t.Fatalf("want error containing %q, got nil", tt.want)
			}
			if !strings.Contains(err.Error(), tt.want) {
				t.Errorf("error = %q, want it to contain %q", err, tt.want)
			}
			if strings.Contains(err.Error(), "\n") {
				t.Errorf("error must be one line: %q", err)
			}
		})
	}
}

func TestFirstErrorWins(t *testing.T) {
	_, err := Load(func(string) string { return "" })
	if err == nil || err.Error() != "BASE_URL is required" {
		t.Fatalf("err = %v, want exactly BASE_URL is required", err)
	}
}
