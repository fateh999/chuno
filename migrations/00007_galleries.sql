-- Galleries. A gallery keeps the storage connection it was made with, so
-- changing storage only affects new galleries. Its link expires a number of
-- days after it is first shared, so the expiry is kept as days plus the time
-- of the first share, not as a date. Migrations only add.

-- +goose Up
CREATE TABLE galleries (
    id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    name              text        NOT NULL,
    event_type        text        NOT NULL CHECK (event_type IN ('wedding', 'engagement', 'pre_wedding', 'other')),
    event_date        date        NOT NULL,
    -- How many photos the family can pick, counted over all their phones.
    album_limit       integer     NOT NULL CHECK (album_limit > 0),
    -- The link works for this many days after first_shared_at. The New
    -- gallery form offers 7, 15 and 30, or a custom number.
    expiry_days       integer     NOT NULL CHECK (expiry_days > 0),
    -- When a client link was first shared; NULL until then.
    first_shared_at   timestamptz,
    pin_enabled       boolean     NOT NULL DEFAULT false,
    watermark         boolean     NOT NULL DEFAULT true,
    -- Also make 3000 px copies. Off by default.
    full_quality      boolean     NOT NULL DEFAULT false,
    -- What the family can download: off, picks or all.
    downloads         text        NOT NULL DEFAULT 'off' CHECK (downloads IN ('off', 'picks', 'all')),
    -- draft: not shared yet. shared: the link is out. submitted: the family
    -- sent their picks. closed: selections closed or the gallery removed.
    status            text        NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'shared', 'submitted', 'closed')),
    submitted_at      timestamptz,
    storage_config_id uuid        NOT NULL REFERENCES storage_configs (id),
    created_by        uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX galleries_created_at_idx ON galleries (created_at DESC);
