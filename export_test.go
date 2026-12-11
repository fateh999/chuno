package chuno

import (
	"cmp"
	"encoding/csv"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/fateh999/chuno/internal/auth"
)

func TestExportName(t *testing.T) {
	for in, want := range map[string]string{
		"Riya & Kabir":        "Riya & Kabir - picks.csv",
		" रिया / कबीर: 2026 ": "रिया - कबीर- 2026 - picks.csv",
		"  ":                  "Gallery - picks.csv",
	} {
		if got := exportName(in); got != want {
			t.Errorf("exportName(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestExportCSV(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	g := a.createGallery(owner, galleryBody("रिया & Kabir", nil))
	a.addPhotos(owner, g.ID, "हल्दी", "DSC 0002.JPG", "शादी_01.jpg", "DSC 0010.JPG", "DSC 0003.JPG")
	a.addPhotos(owner, g.ID, "Wedding", "DSC 0002.JPG", "W, \"quoted\".jpg")
	token := tokenOf(a.t, a.changeGallery(owner, g.ID, "share").Link)
	v := a.clientOpen(token, phoneA, nil)
	id := map[string]string{}
	for _, f := range v.Functions {
		for _, p := range a.swipePage(token, f.ID, 0, nil).Photos {
			id[f.Name+"/"+p.Filename] = p.ID
		}
	}
	at := time.Date(2026, 12, 8, 15, 44, 5, 0, time.UTC)
	a.sendPicks(token, picksBody(phoneA, 0,
		change(id["हल्दी/DSC 0010.JPG"], pickPicked, at),
		change(id["हल्दी/शादी_01.jpg"], pickPicked, at),
		change(id["हल्दी/DSC 0002.JPG"], pickMaybe, at),
		change(id["हल्दी/DSC 0003.JPG"], pickSkipped, at),
		change(id["Wedding/DSC 0002.JPG"], pickPicked, at),
		change(id["Wedding/W, \"quoted\".jpg"], pickPicked, at),
	), nil)

	// Before the family sends: the picks so far, in gallery order.
	rec := a.get("/api/galleries/"+g.ID+"/export.csv", owner)
	if rec.Code != http.StatusOK {
		t.Fatalf("export = %d %s", rec.Code, rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); ct != "text/csv; charset=utf-8" {
		t.Errorf("Content-Type = %q", ct)
	}
	if cd := rec.Header().Get("Content-Disposition"); !strings.HasPrefix(cd, "attachment; filename*=utf-8''") || !strings.Contains(cd, "Kabir%20-%20picks.csv") {
		t.Errorf("Content-Disposition = %q", cd)
	}
	body := rec.Body.String()
	if !strings.HasPrefix(body, utf8BOM) {
		t.Error("no byte order mark")
	}
	rows, err := csv.NewReader(strings.NewReader(strings.TrimPrefix(body, utf8BOM))).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	want := [][]string{
		{"function", "filename", "status", "picked_at"},
		{"हल्दी", "DSC 0002.JPG", "maybe", "2026-12-08T15:44:05Z"},
		{"हल्दी", "DSC 0010.JPG", "picked", "2026-12-08T15:44:05Z"},
		{"हल्दी", "शादी_01.jpg", "picked", "2026-12-08T15:44:05Z"},
		{"Wedding", "DSC 0002.JPG", "picked", "2026-12-08T15:44:05Z"},
		{"Wedding", "W, \"quoted\".jpg", "picked", "2026-12-08T15:44:05Z"},
	}
	if len(rows) != len(want) {
		t.Fatalf("rows = %q", rows)
	}
	for i := range want {
		if strings.Join(rows[i], "|") != strings.Join(want[i], "|") {
			t.Errorf("row %d = %q, want %q", i, rows[i], want[i])
		}
	}

	// Uploaders can't export; unknown galleries are 404.
	uploader := a.member(owner, "sam@example.com", auth.RoleUploader)
	if rec := a.get("/api/galleries/"+g.ID+"/export.csv", uploader); rec.Code != http.StatusForbidden {
		t.Errorf("uploader export = %d", rec.Code)
	}
	if rec := a.get("/api/galleries/00000000-0000-4000-8000-000000000000/export.csv", owner); rec.Code != http.StatusNotFound {
		t.Errorf("unknown gallery = %d", rec.Code)
	}
}

// TestExportJSON: the CSV's rows with each original's size, for the
// browser's copy to a folder. Two Wedding photos share a name and are told
// apart by size; a photo from before sizes were kept has 0.
func TestExportJSON(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	g := a.createGallery(owner, galleryBody("Riya & Kabir", nil))
	links := a.uploadLinks(owner, g.ID, linkBody(5, []int{400, 1600}, 440e3))
	sized := func(p photoRegistration, size int64) photoRegistration {
		p.OriginalBytes = size
		return p
	}
	body := registerBody(true,
		sized(reg(links[0].ID, "Haldi", "DSC_0001.JPG"), 8_000_001),
		sized(reg(links[1].ID, "Wedding", "DSC_0001.JPG"), 7_000_001),
		sized(reg(links[2].ID, "Wedding", "DSC_0001.JPG"), 7_000_002), // a second camera, same name
		reg(links[3].ID, "Wedding", "DSC_0002.JPG"),                   // no size: from an older page
		sized(reg(links[4].ID, "Wedding", "DSC_0003.JPG"), 5_000_000),
	)
	if rec := a.post("/api/galleries/"+g.ID+"/photos", body, owner); rec.Code != http.StatusOK {
		t.Fatalf("register = %d %s", rec.Code, rec.Body.String())
	}
	token := tokenOf(a.t, a.changeGallery(owner, g.ID, "share").Link)
	v := a.clientOpen(token, phoneA, nil)
	at := time.Date(2026, 12, 8, 15, 44, 5, 0, time.UTC)
	var changes []pickChange
	for _, f := range v.Functions {
		for _, p := range a.swipePage(token, f.ID, 0, nil).Photos {
			status := pickPicked
			switch p.Filename {
			case "DSC_0002.JPG":
				status = pickMaybe
			case "DSC_0003.JPG":
				status = pickSkipped
			}
			changes = append(changes, change(p.ID, status, at))
		}
	}
	a.sendPicks(token, picksBody(phoneA, 0, changes...), nil)

	rec := a.get("/api/galleries/"+g.ID+"/export.json", owner)
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("export.json = %d %v %s", rec.Code, rec.Header(), rec.Body.String())
	}
	var got struct{ Picks []exportPick }
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	// Gallery order (Haldi, then Wedding); the two DSC_0001s in either order.
	if len(got.Picks) != 4 || got.Picks[0] != (exportPick{"Haldi", "DSC_0001.JPG", "picked", 8_000_001}) {
		t.Fatalf("picks = %+v", got.Picks)
	}
	slices.SortStableFunc(got.Picks, func(x, y exportPick) int { return cmp.Compare(x.OriginalBytes, y.OriginalBytes) })
	want := []exportPick{
		{"Wedding", "DSC_0002.JPG", "maybe", 0},
		{"Wedding", "DSC_0001.JPG", "picked", 7_000_001},
		{"Wedding", "DSC_0001.JPG", "picked", 7_000_002},
		{"Haldi", "DSC_0001.JPG", "picked", 8_000_001},
	}
	if !slices.Equal(got.Picks, want) {
		t.Errorf("picks = %+v, want %+v", got.Picks, want)
	}

	// The same rules as the CSV: uploaders can't, unknown galleries are 404.
	uploader := a.member(owner, "sam@example.com", auth.RoleUploader)
	if rec := a.get("/api/galleries/"+g.ID+"/export.json", uploader); rec.Code != http.StatusForbidden {
		t.Errorf("uploader export.json = %d", rec.Code)
	}
	if rec := a.get("/api/galleries/00000000-0000-4000-8000-000000000000/export.json", owner); rec.Code != http.StatusNotFound {
		t.Errorf("unknown gallery = %d", rec.Code)
	}
}
