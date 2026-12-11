package chuno

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

func (a *authTest) downloadList(token string, ck *http.Cookie) downloadsResponse {
	a.t.Helper()
	rec := a.get(clientAPIPath+token+"/downloads", ck)
	var resp downloadsResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &resp) != nil {
		a.t.Fatalf("downloads = %d %s", rec.Code, rec.Body.String())
	}
	return resp
}

func fileNames(files []downloadFile) string {
	var s []string
	for _, f := range files {
		s = append(s, f.Function+"/"+f.Name)
	}
	return strings.Join(s, " ")
}

func TestDownloadNames(t *testing.T) {
	if got := downloadName("DSC_0001.JPG", "webp"); got != "DSC_0001.webp" {
		t.Errorf("webp name = %q", got)
	}
	if got := downloadName("शादी 01.jpeg", "jpeg"); got != "शादी 01.jpg" {
		t.Errorf("jpeg name = %q", got)
	}
	if got := downloadName(".JPG", "webp"); got != "photo.webp" {
		t.Errorf("no base name = %q", got)
	}
	files := []downloadFile{{Function: "Haldi", Name: "A.webp"}, {Function: "Haldi", Name: "a.webp"}, {Function: "Wedding", Name: "A.webp"}, {Function: "Haldi", Name: "A.webp"}}
	uniqueNames(files)
	if got := fileNames(files); got != "Haldi/A.webp Haldi/a (2).webp Wedding/A.webp Haldi/A (3).webp" {
		t.Errorf("unique names = %s", got)
	}
}

func TestClientDownloads(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	id, token, _ := a.sharedGallery(owner, "Riya & Kabir", false)
	v := a.clientOpen(token, phoneA, nil)
	haldi := a.swipePage(token, v.Functions[0].ID, 0, nil).Photos
	w := a.swipePage(token, v.Functions[1].ID, 0, nil).Photos[0]
	a.sendPicks(token, picksBody(phoneA, 0, change(haldi[1].ID, pickPicked, time.Now()), change(w.ID, pickPicked, time.Now())), nil)

	// Off by default: no downloads in the view, and the API refuses.
	if v.Downloads != "" {
		t.Errorf("downloads in view = %q", v.Downloads)
	}
	for _, p := range []string{"/downloads", "/downloads/" + haldi[1].ID} {
		if rec := a.get(clientAPIPath+token+p, nil); rec.Code != http.StatusForbidden || errorOf(rec) != msgDownloadsOff {
			t.Errorf("%s with downloads off = %d %s", p, rec.Code, rec.Body.String())
		}
	}

	// Picks only: the picked photos, sharpest copy first, by function.
	a.exec(`UPDATE $schema.galleries SET downloads = 'picks' WHERE id = $1`, id)
	a.exec(`UPDATE $schema.photos SET key_3000 = replace(key_1600, '/1600.', '/3000.'), bytes_3000 = 900000 WHERE id = $1`, w.ID)
	if v := a.clientOpen(token, phoneA, nil); v.Downloads != downloadsPicks {
		t.Errorf("view downloads = %q", v.Downloads)
	}
	list := a.downloadList(token, nil)
	if got := fileNames(list.Files); got != "Haldi/DSC_2.webp Wedding/W_1.webp" {
		t.Fatalf("picked files = %s", got)
	}
	if f := list.Files[1]; !strings.Contains(f.URL, "/3000.") || f.Bytes != 900000 {
		t.Errorf("wedding file = %+v, want the 3000 px copy", f)
	}
	if f := list.Files[0]; !strings.Contains(f.URL, "/1600.") || list.Bytes != f.Bytes+900000 {
		t.Errorf("haldi file = %+v, total %d", f, list.Bytes)
	}

	// One photo from full screen: a link that saves it, picked photos only.
	rec := a.get(clientAPIPath+token+"/downloads/"+haldi[1].ID, nil)
	var one downloadFile
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &one) != nil {
		t.Fatalf("download = %d %s", rec.Code, rec.Body.String())
	}
	u, _ := url.Parse(one.URL)
	if one.Name != "DSC_2.webp" || u.Query().Get("response-content-disposition") != `attachment; filename="DSC_2.webp"` {
		t.Errorf("single download = %+v", one)
	}
	if rec := a.get(clientAPIPath+token+"/downloads/"+haldi[0].ID, nil); rec.Code != http.StatusForbidden || errorOf(rec) != msgNotPicked {
		t.Errorf("unpicked photo = %d %s", rec.Code, rec.Body.String())
	}
	if rec := a.get(clientAPIPath+token+"/downloads/00000000-0000-4000-8000-000000000000", nil); rec.Code != http.StatusNotFound {
		t.Errorf("unknown photo = %d", rec.Code)
	}

	// All photos: every photo, picked or not, and it still works once sent.
	a.exec(`UPDATE $schema.galleries SET downloads = 'all' WHERE id = $1`, id)
	a.submit(token, phoneA, nil)
	if got := fileNames(a.downloadList(token, nil).Files); got != "Haldi/DSC_1.webp Haldi/DSC_2.webp Wedding/W_1.webp" {
		t.Errorf("all files = %s", got)
	}
	if rec := a.get(clientAPIPath+token+"/downloads/"+haldi[0].ID, nil); rec.Code != http.StatusOK {
		t.Errorf("any photo with all = %d", rec.Code)
	}
	if v := a.clientOpen(token, phoneB, nil); v.Downloads != downloadsAll || v.State != clientSubmitted {
		t.Errorf("sent view = %+v", v)
	}

	// Once the cleanup removed the photos (#29), there's nothing to download.
	a.exec(`UPDATE $schema.galleries SET photos_removed_at = now() WHERE id = $1`, id)
	if v := a.clientOpen(token, phoneB, nil); v.Downloads != "" {
		t.Errorf("removed view downloads = %q", v.Downloads)
	}
	if rec := a.get(clientAPIPath+token+"/downloads", nil); rec.Code != http.StatusConflict {
		t.Errorf("downloads after removal = %d %s", rec.Code, rec.Body.String())
	}
}

func TestClientDownloadsNeedPIN(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	id, token, _ := a.sharedGallery(owner, "Riya & Kabir", true)
	a.exec(`UPDATE $schema.galleries SET downloads = 'all' WHERE id = $1`, id)
	if rec := a.get(clientAPIPath+token+"/downloads", nil); rec.Code != http.StatusForbidden || errorOf(rec) != msgNeedPIN {
		t.Errorf("downloads without PIN = %d %s", rec.Code, rec.Body.String())
	}
	if v := a.clientOpen(token, phoneA, nil); v.Downloads != "" {
		t.Errorf("locked view downloads = %q", v.Downloads)
	}
}
