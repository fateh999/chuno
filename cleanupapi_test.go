package chuno

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"
)

// TestRemovedPhotosAPI: once a gallery's photos are removed, the API says
// so, signs no links to them, keeps the picks' names, and refuses changes
// that would need the files.
func TestRemovedPhotosAPI(t *testing.T) {
	a := newAuthTest(t, fakeS3)
	owner := a.owner()
	id, token, _ := a.sharedGallery(owner, "Riya & Kabir", false)
	v := a.clientOpen(token, phoneA, nil)
	if v.PhotosRemovedAt != nil || v.Cover == nil {
		t.Fatalf("before: removed %v, cover %v", v.PhotosRemovedAt, v.Cover)
	}
	photo := a.swipePage(token, v.Functions[0].ID, 0, nil).Photos[0]
	a.sendPicks(token, picksBody(phoneA, 0, change(photo.ID, pickPicked, time.Now())), nil)
	a.submit(token, phoneA, nil)
	if p := a.galleryPage(owner, id); p.PhotosRemovedAt != nil || p.Submission.Latest[0].URL == "" {
		t.Fatalf("before: %+v", p.gallery)
	}
	// A second gallery, still open for picking.
	openID, openToken, _ := a.sharedGallery(owner, "Sana & Arjun", false)

	removed := time.Now().Add(-time.Hour).UTC().Truncate(time.Second)
	a.exec(`UPDATE $schema.galleries SET photos_removed_at = $1`, removed)

	// The photographer's side.
	p := a.galleryPage(owner, id)
	if p.PhotosRemovedAt == nil || !p.PhotosRemovedAt.Equal(removed) || p.Picks != 1 || p.Photos != 3 {
		t.Errorf("page: removed %v, %d picks, %d photos", p.PhotosRemovedAt, p.Picks, p.Photos)
	}
	if l := p.Submission.Latest; len(l) != 1 || l[0].Filename != photo.Filename || l[0].URL != "" {
		t.Errorf("latest picks = %+v", l)
	}
	if row := a.dashboardRow(owner, id); row.PhotosRemovedAt == nil {
		t.Error("dashboard row has no photosRemovedAt")
	}
	if rec := a.get(fmt.Sprintf("/api/galleries/%s/photos?function=%s", id, p.Functions[0].ID), owner); rec.Code != http.StatusConflict || errorOf(rec) != msgPhotosRemoved {
		t.Errorf("thumbnails = %d %s", rec.Code, rec.Body.String())
	}
	for _, action := range []string{"share", "extend", "reopen", "pin"} {
		if rec := a.post("/api/galleries/"+id+"/"+action, "", owner); rec.Code != http.StatusConflict || errorOf(rec) != msgPhotosRemoved {
			t.Errorf("%s = %d %s", action, rec.Code, rec.Body.String())
		}
	}
	if rec := a.send(http.MethodPut, "/api/galleries/"+id+"/settings", settingsBody(nil), owner); rec.Code != http.StatusConflict {
		t.Errorf("settings = %d", rec.Code)
	}

	// Uploads are refused.
	var st uploadStatusResponse
	if rec := a.get("/api/galleries/"+id+"/upload", owner); rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &st) != nil || st.Blocked != msgUploadRemoved {
		t.Errorf("upload status = %d %q", rec.Code, st.Blocked)
	}
	if rec := a.post("/api/galleries/"+id+"/upload-links", linkBody(1, []int{400, 1600}, 20), owner); rec.Code != http.StatusConflict || errorOf(rec) != msgUploadRemoved {
		t.Errorf("upload links = %d %s", rec.Code, rec.Body.String())
	}
	if rec := a.post("/api/galleries/"+id+"/photos", registerBody(true, reg(newPhotoID().String(), "Haldi", "X.JPG")), owner); rec.Code != http.StatusConflict || errorOf(rec) != msgUploadRemoved {
		t.Errorf("register = %d %s", rec.Code, rec.Body.String())
	}

	// The family's side: the sent selection says so, and no links are signed.
	v = a.clientOpen(token, phoneA, nil)
	if v.State != clientSubmitted || v.PhotosRemovedAt == nil || v.Picks == nil || *v.Picks != 1 {
		t.Errorf("sent view = %+v", v)
	}
	if rec := a.get(clientAPIPath+token+"/review?filter=picked", nil); rec.Code != http.StatusConflict || errorOf(rec) != msgClientPhotosRemoved {
		t.Errorf("review = %d %s", rec.Code, rec.Body.String())
	}
	v = a.clientOpen(openToken, phoneB, nil)
	if v.PhotosRemovedAt == nil || v.Cover != nil {
		t.Errorf("open view: removed %v, cover %v", v.PhotosRemovedAt, v.Cover)
	}
	if rec := a.get(clientAPIPath+openToken+"/photos?function="+v.Functions[0].ID, nil); rec.Code != http.StatusConflict || errorOf(rec) != msgClientPhotosRemoved {
		t.Errorf("swipe = %d %s", rec.Code, rec.Body.String())
	}

	// Closing and deleting still work.
	if c := a.changeGallery(owner, id, "close"); c.Status != statusClosed || c.PhotosRemovedAt == nil {
		t.Errorf("close = %s", c.Status)
	}
	if rec := a.send(http.MethodDelete, "/api/galleries/"+openID, "", owner); rec.Code != http.StatusNoContent {
		t.Errorf("delete = %d", rec.Code)
	}
}
