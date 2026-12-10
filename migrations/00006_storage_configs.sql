-- Storage connections. Each gallery (from #10) will keep the id of the
-- connection it was made with, so changing storage only affects new
-- galleries: old connections stay, marked retired. Migrations only add.

-- +goose Up
CREATE TABLE storage_configs (
    id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    -- 'install': the S3_* environment variables (keys are never stored).
    -- 'app': entered on the Storage page.
    source           text        NOT NULL CHECK (source IN ('install', 'app')),
    -- The provider picked on the Storage page: r2, s3 or other.
    provider         text        NOT NULL,
    -- The S3 API address. Links are always signed on it.
    endpoint         text        NOT NULL,
    region           text        NOT NULL,
    bucket           text        NOT NULL,
    -- STORAGE_PREFIX when the connection was made.
    prefix           text        NOT NULL DEFAULT '',
    access_key_id    text        NOT NULL DEFAULT '',
    -- The secret access key, AES-256-GCM under a key derived from SECRET_KEY.
    -- NULL for 'install' connections.
    secret_key_enc   bytea,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    -- Set when another connection replaced this one for new galleries.
    retired_at       timestamptz,

    -- The last connection test: each step, and the first failure.
    tested_at        timestamptz,
    test_write       boolean,
    test_read        boolean,
    test_delete      boolean,
    -- '' when the last test passed. Otherwise access_denied, no_bucket,
    -- unreachable, public, keys_unreadable or error.
    failure          text        NOT NULL DEFAULT '',
    failure_detail   text        NOT NULL DEFAULT '',
    -- When the tests started failing; NULL while they pass.
    failing_since    timestamptz
);
-- One current connection at a time.
CREATE UNIQUE INDEX storage_configs_one_current ON storage_configs ((true)) WHERE retired_at IS NULL;
