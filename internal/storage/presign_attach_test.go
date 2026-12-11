package storage

import "testing"

func TestAttachment(t *testing.T) {
	for in, want := range map[string]string{
		"chuno-backup.tar.gz": `attachment; filename="chuno-backup.tar.gz"`,
		`say "hi".jpg`:        `attachment; filename="say _hi_.jpg"; filename*=UTF-8''say%20%22hi%22.jpg`,
		"शादी 01; (2).webp":   `attachment; filename="____ 01; (2).webp"; filename*=UTF-8''%E0%A4%B6%E0%A4%BE%E0%A4%A6%E0%A5%80%2001%3B%20%282%29.webp`,
	} {
		if got := attachment(in); got != want {
			t.Errorf("attachment(%q) =\n %s\nwant\n %s", in, got, want)
		}
	}
}
