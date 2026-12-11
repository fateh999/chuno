package backup

import (
	"path"
	"regexp"
	"slices"
	"strings"
	"time"
)

// Where backups live in the bucket, under STORAGE_PREFIX, and how many stay.
const (
	Folder      = "backups"
	Keep        = 14
	ContentType = "application/gzip"
)

// nameTime is fixed width, so names sort in time order.
const nameTime = "20060102T150405.000Z"

var keyPattern = regexp.MustCompile(`^backups/chuno-backup-\d{8}T\d{6}\.\d{3}Z\.json\.gz$`)

// Key is the bucket key (under the prefix) for a backup made at t, like
// backups/chuno-backup-20261211T020000.000Z.json.gz.
func Key(t time.Time) string {
	return Folder + "/chuno-backup-" + t.UTC().Format(nameTime) + ".json.gz"
}

// FileName is the name a downloaded backup is saved as.
func FileName(key string) string { return path.Base(key) }

// IsKey reports whether key is a backup Chuno made. Other files in the
// folder are never touched.
func IsKey(key string) bool { return keyPattern.MatchString(key) }

// TimeOf returns when the backup at key was made, from its name.
func TimeOf(key string) (time.Time, bool) {
	if !IsKey(key) {
		return time.Time{}, false
	}
	name := strings.TrimSuffix(strings.TrimPrefix(path.Base(key), "chuno-backup-"), ".json.gz")
	t, err := time.Parse(nameTime, name)
	return t, err == nil
}

// Latest returns the newest backup key in keys, or "" when there is none.
func Latest(keys []string) string {
	latest := ""
	for _, k := range keys {
		if IsKey(k) && k > latest {
			latest = k
		}
	}
	return latest
}

// Expired returns the backups to delete so that the newest keep stay,
// oldest first.
func Expired(keys []string, keep int) []string {
	var ours []string
	for _, k := range keys {
		if IsKey(k) {
			ours = append(ours, k)
		}
	}
	slices.Sort(ours)
	ours = slices.Compact(ours)
	if len(ours) <= keep {
		return nil
	}
	return ours[:len(ours)-keep]
}
