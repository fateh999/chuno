-- The daily update check's last answer, for the owner's "new version"
-- banner. One row, written by the update_check job. The running version is
-- not stored: the banner compares with it when asked, so it goes away by
-- itself after an update. Migrations only add.

-- +goose Up
CREATE TABLE update_check (
    -- Always true: there is at most one row.
    id                boolean     PRIMARY KEY DEFAULT true CHECK (id),
    -- The latest published release's tag, like v1.4.0. '' when GitHub has
    -- none (or the repo is private).
    latest_version    text        NOT NULL DEFAULT '',
    -- The release's page on GitHub, with its notes ("What's new").
    release_url       text        NOT NULL DEFAULT '',
    -- When GitHub last answered.
    checked_at        timestamptz NOT NULL DEFAULT now(),
    -- The owner closed the banner for this version. A newer one shows again.
    dismissed_version text        NOT NULL DEFAULT ''
);
