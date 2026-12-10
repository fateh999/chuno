-- Photos and the functions (Haldi, Mehendi, ...) they belong to. The
-- photographer's browser resizes each photo and uploads its copies straight
-- to the gallery's bucket; the server only keeps these records. Migrations
-- only add.

-- +goose Up
CREATE TABLE gallery_functions (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    gallery_id  uuid        NOT NULL REFERENCES galleries (id) ON DELETE CASCADE,
    -- From the subfolder's name, tidied by the browser.
    name        text        NOT NULL,
    -- Order on the gallery page: the order the folders were uploaded in.
    position    integer     NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (gallery_id, name)
);

CREATE TABLE photos (
    -- Handed out with the upload links, before the files are uploaded, so a
    -- repeated registration of the same photo is ignored.
    id           uuid        PRIMARY KEY,
    gallery_id   uuid        NOT NULL REFERENCES galleries (id) ON DELETE CASCADE,
    function_id  uuid        NOT NULL REFERENCES gallery_functions (id) ON DELETE CASCADE,
    -- The original file's name, for the photographer's exports.
    filename     text        NOT NULL,
    -- The original's size after EXIF orientation. Each copy has the same
    -- shape with its long edge at min(size, the original's long edge).
    width        integer     NOT NULL CHECK (width > 0),
    height       integer     NOT NULL CHECK (height > 0),
    -- webp, or jpeg where the browser can't make WebP.
    format       text        NOT NULL CHECK (format IN ('webp', 'jpeg')),
    -- Object keys, relative to the storage prefix, and their sizes in bytes.
    -- 400 px (grid) and 1600 px (swipe) always exist; 3000 px only when the
    -- gallery had full-quality view on.
    key_400      text        NOT NULL,
    bytes_400    bigint      NOT NULL CHECK (bytes_400 > 0),
    key_1600     text        NOT NULL,
    bytes_1600   bigint      NOT NULL CHECK (bytes_1600 > 0),
    key_3000     text,
    bytes_3000   bigint      CHECK (bytes_3000 > 0),
    created_by   uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    CHECK ((key_3000 IS NULL) = (bytes_3000 IS NULL))
);
CREATE INDEX photos_gallery_idx ON photos (gallery_id, function_id);

-- When upload links were last handed out for the gallery. The dashboard shows
-- "uploading" for a few minutes after.
ALTER TABLE galleries ADD COLUMN last_upload_at timestamptz;
