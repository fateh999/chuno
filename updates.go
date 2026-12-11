package chuno

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/fateh999/chuno/internal/auth"
	"github.com/fateh999/chuno/internal/db/dbgen"
	"github.com/fateh999/chuno/internal/jobs"
	"github.com/fateh999/chuno/internal/updates"
	"github.com/fateh999/chuno/internal/version"
)

// The "new version" notice. A daily job asks GitHub for the latest release
// and keeps the answer; the owner's dashboard asks GET /api/update whether
// to show the banner. UPDATE_CHECK=false means no job, no network call and
// no banner.

const (
	jobUpdateCheck   = "update_check"
	updateCheckEvery = 24 * time.Hour
)

type updatesAPI struct {
	*authAPI
	checker *updates.Checker
	// version is the running version. Tests change it.
	version string
}

func newUpdatesAPI(a *authAPI) *updatesAPI {
	return &updatesAPI{
		authAPI: a,
		checker: &updates.Checker{API: a.cfg.ReleasesAPI, Version: version.Version},
		version: version.Version,
	}
}

// jobs adds the daily check when UPDATE_CHECK is on. With it off, a job row
// left from before is never claimed: no handler takes it.
func (u *updatesAPI) jobs(q *jobs.Queue) {
	if u.cfg.UpdateCheck {
		q.Every(jobUpdateCheck, updateCheckEvery, u.checkJob)
	}
}

// checkJob asks GitHub once. It never fails the job over GitHub: when GitHub
// can't be reached it keeps the last answer, logs one line and tries again
// at its next turn, a day later. No release (a 404, which a private repo
// also answers) clears the answer, so no banner shows.
func (u *updatesAPI) checkJob(ctx context.Context, j jobs.Job) error {
	rel, err := u.checker.Latest(ctx)
	switch {
	case errors.Is(err, updates.ErrNoRelease):
		rel = updates.Release{}
	case err != nil:
		u.logger.Info("update check: no answer from GitHub, trying again tomorrow", "err", err)
		return nil
	}
	return u.db.InSchema(ctx, j.Schema, func(q *dbgen.Queries) error {
		return q.SaveUpdateCheck(ctx, dbgen.SaveUpdateCheckParams{LatestVersion: rel.Version, ReleaseUrl: rel.URL})
	})
}

func (u *updatesAPI) routes(r chi.Router) {
	r.Group(func(r chi.Router) {
		r.Use(u.requirePermission(auth.PermUpdatesView))
		r.Get("/api/update", u.get)
		r.Post("/api/update/dismiss", u.dismiss)
	})
}

// updateNotice is the banner and its How to update steps.
type updateNotice struct {
	// Version is the new release and Current the running one, both without
	// the v: "1.4.0".
	Version string `json:"version"`
	Current string `json:"current"`
	// Tag is the release's tag and image tag: "v1.4.0".
	Tag string `json:"tag"`
	// URL is the release's page with its notes: "What's new".
	URL string `json:"url"`
	// Image is the Docker image to pull.
	Image string `json:"image"`
}

type updateResponse struct {
	// Update is null when there is nothing to show.
	Update *updateNotice `json:"update"`
}

// GET /api/update: the notice, if a newer release is out and the owner
// hasn't closed it for that version.
func (u *updatesAPI) get(w http.ResponseWriter, r *http.Request) {
	var resp updateResponse
	if !u.cfg.UpdateCheck {
		writeJSON(w, http.StatusOK, resp)
		return
	}
	err := u.db.Tx(r, func(q *dbgen.Queries) error {
		row, err := q.GetUpdateCheck(r.Context())
		if errors.Is(err, pgx.ErrNoRows) {
			return nil // not checked yet
		}
		if err != nil {
			return err
		}
		resp.Update = u.notice(row)
		return nil
	})
	if err != nil {
		u.serverError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

// notice is the banner for row, or nil when there is none to show.
func (u *updatesAPI) notice(row dbgen.UpdateCheck) *updateNotice {
	if row.LatestVersion == "" || row.LatestVersion == row.DismissedVersion || !updates.Newer(row.LatestVersion, u.version) {
		return nil
	}
	latest, _ := updates.Parse(row.LatestVersion)
	current, _ := updates.Running(u.version)
	return &updateNotice{
		Version: latest.String(), Current: current.String(), Tag: row.LatestVersion,
		URL: row.ReleaseUrl, Image: updates.Image,
	}
}

type dismissRequest struct {
	// Tag is the notice's tag, like v1.4.0.
	Tag string `json:"tag"`
}

// POST /api/update/dismiss: close the banner for one version. A newer
// release shows it again.
func (u *updatesAPI) dismiss(w http.ResponseWriter, r *http.Request) {
	var req dismissRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	if _, ok := updates.Parse(req.Tag); !ok || len(req.Tag) > 64 {
		writeJSON(w, http.StatusBadRequest, apiError{Error: "Bad request."})
		return
	}
	err := u.db.Tx(r, func(q *dbgen.Queries) error {
		return q.DismissUpdate(r.Context(), req.Tag)
	})
	if err != nil {
		u.serverError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, updateResponse{})
}
