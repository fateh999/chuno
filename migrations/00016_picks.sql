-- The family's picks: one shared selection per gallery, over every phone
-- on the link. Migrations only add.

-- +goose Up
-- Each photo's status in the selection. A photo with no row hasn't been
-- swiped. Undo puts a photo back to how it was, which can be 'unseen'.
-- Phones send when each change was made (set_at); an older change never
-- overwrites a newer one, so the last swipe wins even when a phone syncs
-- late (#19).
CREATE TABLE picks (
    photo_id   uuid        PRIMARY KEY REFERENCES photos (id) ON DELETE CASCADE,
    gallery_id uuid        NOT NULL REFERENCES galleries (id) ON DELETE CASCADE,
    status     text        NOT NULL CHECK (status IN ('picked', 'maybe', 'skipped', 'unseen')),
    set_at     timestamptz NOT NULL,
    -- The phone that made the change.
    device_id  uuid        NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX picks_gallery_idx ON picks (gallery_id, status);

-- Which photos each phone has swiped, for the photographer's stats (#24).
CREATE TABLE photo_views (
    photo_id   uuid        NOT NULL REFERENCES photos (id) ON DELETE CASCADE,
    gallery_id uuid        NOT NULL REFERENCES galleries (id) ON DELETE CASCADE,
    device_id  uuid        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (photo_id, device_id)
);
CREATE INDEX photo_views_device_idx ON photo_views (gallery_id, device_id);

-- Time each phone spent picking, from the phone's own count of time with
-- the page open and in front.
ALTER TABLE client_devices ADD COLUMN active_seconds integer NOT NULL DEFAULT 0 CHECK (active_seconds >= 0);
