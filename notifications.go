package chuno

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"html/template"
	"net/http"
	"net/url"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/config"
	"github.com/fateh999/chuno/internal/db/dbgen"
	"github.com/fateh999/chuno/internal/email"
	"github.com/fateh999/chuno/internal/jobs"
)

// Email notifications: each kind goes to the team members whose role has its
// permission, unless they turned it off on the Account page. They are only
// sent once email is set up, in the server settings or on Settings → Email;
// without it everything else works the same.

// notifySelectionSent: a family sent their picks.
const notifySelectionSent = "selection_sent"

type notificationKind struct {
	id   string
	perm auth.Permission
}

// notificationKinds in the order the Account page lists them.
var notificationKinds = []notificationKind{
	{notifySelectionSent, auth.PermGalleriesManage},
}

const msgUnknownNotification = "That isn't a notification you can change."

func (a *authAPI) notificationRoutes(r chi.Router) {
	r.Group(func(r chi.Router) {
		// Everyone on the team; each sees the kinds their role gets.
		r.Use(a.requirePermission(auth.PermPhotosUpload))
		r.Get("/api/account/notifications", a.notifications)
		r.Post("/api/account/notifications", a.setNotification)
	})
}

type notificationSetting struct {
	Kind string `json:"kind"`
	On   bool   `json:"on"`
}

type notificationsResponse struct {
	Notifications []notificationSetting `json:"notifications"`
}

// GET /api/account/notifications: the kinds this user's role gets, each on
// or off.
func (a *authAPI) notifications(w http.ResponseWriter, r *http.Request) {
	var resp notificationsResponse
	err := a.db.Tx(r, func(q *dbgen.Queries) error {
		var err error
		resp, err = notificationsOf(r.Context(), q, userOf(r))
		return err
	})
	if err != nil {
		a.serverError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

// POST /api/account/notifications {kind, on}: turns one kind on or off.
func (a *authAPI) setNotification(w http.ResponseWriter, r *http.Request) {
	var req notificationSetting
	if !decodeJSON(w, r, &req) {
		return
	}
	user := userOf(r)
	if !receives(user.Role, req.Kind) {
		writeJSON(w, http.StatusBadRequest, apiError{Error: msgUnknownNotification})
		return
	}
	id, err := uuidOf(user.ID)
	if err != nil {
		a.serverError(w, r, err)
		return
	}
	var resp notificationsResponse
	err = a.db.Tx(r, func(q *dbgen.Queries) error {
		if err := q.SetNotificationSetting(r.Context(), dbgen.SetNotificationSettingParams{UserID: id, Kind: req.Kind, Enabled: req.On}); err != nil {
			return err
		}
		resp, err = notificationsOf(r.Context(), q, user)
		return err
	})
	if err != nil {
		a.serverError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

// receives reports whether role gets kind.
func receives(role, kind string) bool {
	for _, k := range notificationKinds {
		if k.id == kind {
			return auth.Can(role, k.perm)
		}
	}
	return false
}

func notificationsOf(ctx context.Context, q *dbgen.Queries, user *sessionUser) (notificationsResponse, error) {
	id, err := uuidOf(user.ID)
	if err != nil {
		return notificationsResponse{}, err
	}
	rows, err := q.ListNotificationSettings(ctx, id)
	if err != nil {
		return notificationsResponse{}, err
	}
	off := map[string]bool{}
	for _, row := range rows {
		off[row.Kind] = !row.Enabled
	}
	resp := notificationsResponse{Notifications: []notificationSetting{}}
	for _, k := range notificationKinds {
		if auth.Can(user.Role, k.perm) {
			resp.Notifications = append(resp.Notifications, notificationSetting{Kind: k.id, On: !off[k.id]})
		}
	}
	return resp, nil
}

// jobSelectionSentEmail emails the team that a family sent their picks.
const jobSelectionSentEmail = "email_selection_sent"

type selectionSentJob struct {
	GalleryID string `json:"galleryId"`
	Picks     int64  `json:"picks"`
}

func (g *galleriesAPI) emailJobs(q *jobs.Queue) {
	q.Handle(jobSelectionSentEmail, g.selectionSentEmailJob)
}

func (g *galleriesAPI) selectionSentEmailJob(ctx context.Context, j jobs.Job) error {
	var p selectionSentJob
	if err := j.Decode(&p); err != nil {
		return err
	}
	var id pgtype.UUID
	if err := id.Scan(p.GalleryID); err != nil {
		return err
	}
	var name string
	err := g.db.InSchema(ctx, j.Schema, func(q *dbgen.Queries) error {
		row, err := q.GetGallery(ctx, id)
		name = row.Name
		return err
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil // deleted since
	}
	if err != nil {
		return err
	}
	// id parsed as a UUID, so the path is safe; escaped all the same.
	link := g.cfg.BaseURL.JoinPath("galleries", url.PathEscape(id.String())).String()
	return g.notify(ctx, j, notifySelectionSent, notice{
		Subject: fmt.Sprintf("%s sent their picks", name),
		Lines:   []string{fmt.Sprintf("%s sent their selection: %s.", name, photoCount(p.Picks))},
		Button:  "See their picks",
		Link:    link,
	})
}

// notify emails n to everyone who gets kind. A retried job doesn't send
// twice: each email's idempotency key is the job and the person.
func (g *galleriesAPI) notify(ctx context.Context, j jobs.Job, kind string, n notice) error {
	var perm auth.Permission
	for _, k := range notificationKinds {
		if k.id == kind {
			perm = k.perm
		}
	}
	var to []dbgen.NotificationRecipientsRow
	var mail *email.Sender
	studio := ""
	err := g.db.InSchema(ctx, j.Schema, func(q *dbgen.Queries) error {
		var err error
		if mail, err = g.mailIn(ctx, q); err != nil || mail == nil {
			return err
		}
		if to, err = q.NotificationRecipients(ctx, dbgen.NotificationRecipientsParams{Kind: kind, Roles: auth.RolesWith(perm)}); err != nil {
			return err
		}
		s, err := q.GetStudioSettings(ctx)
		if err == nil {
			studio = s.Name
		}
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		return err
	})
	if err != nil || mail == nil {
		return err // nil: email was turned off after the job was queued
	}
	n.Studio = studio
	n.Settings = g.cfg.BaseURL.JoinPath("settings", "account").String()
	text, html, err := n.render()
	if err != nil {
		return err
	}
	for _, u := range to {
		m := email.Message{To: u.Email, Subject: n.Subject, Text: text, HTML: html, IdempotencyKey: fmt.Sprintf("chuno-%s-%d-%s", j.Schema, j.ID, u.ID.String())}
		if err := mail.Send(ctx, m); err != nil {
			return err
		}
	}
	if len(to) > 0 {
		g.logger.InfoContext(ctx, "notification emailed", "kind", kind, "people", len(to))
	}
	return nil
}

// newMail is the sender for cfg, nil when email is off.
func newMail(cfg *config.Config) *email.Sender {
	if !cfg.Email.On() {
		return nil
	}
	return email.New(cfg.Email.API, cfg.Email.APIKey, cfg.Email.From)
}

func photoCount(n int64) string {
	if n == 1 {
		return "1 photo"
	}
	return fmt.Sprintf("%d photos", n)
}

// notice is one notification email: a few lines and a button.
type notice struct {
	Subject string
	Lines   []string
	Button  string
	Link    string
	// Filled in by notify.
	Studio   string
	Settings string
}

var noticeHTML = template.Must(template.New("notice").Parse(`<!DOCTYPE html>
<html><body style="margin:0;padding:24px;background:#fff;font-family:Roboto,Arial,sans-serif;color:#1d1b1c">
<div style="max-width:480px;margin:0 auto">
{{range .Lines}}<p style="font-size:16px;line-height:1.5;margin:0 0 16px">{{.}}</p>
{{end}}<p style="margin:24px 0"><a href="{{.Link}}" style="display:inline-block;background:#9c2b5c;color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:999px">{{.Button}}</a></p>
<p style="font-size:13px;line-height:1.5;color:#6b5e63;margin:32px 0 0">{{if .Studio}}{{.Studio}} · {{end}}Chuno Photos. You get this because you're on the team. <a href="{{.Settings}}" style="color:#6b5e63">Turn these emails off</a>.</p>
</div></body></html>
`))

// render gives the email as plain text and as HTML.
func (n notice) render() (string, string, error) {
	var t strings.Builder
	for _, l := range n.Lines {
		t.WriteString(l + "\n\n")
	}
	t.WriteString(n.Button + ": " + n.Link + "\n\n-- \n")
	if n.Studio != "" {
		t.WriteString(n.Studio + " · ")
	}
	t.WriteString("Chuno Photos. You get this because you're on the team.\nTurn these emails off: " + n.Settings + "\n")
	var h bytes.Buffer
	if err := noticeHTML.Execute(&h, n); err != nil {
		return "", "", err
	}
	return t.String(), h.String(), nil
}
