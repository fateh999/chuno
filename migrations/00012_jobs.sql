-- Background jobs. Postgres is the queue: no Redis, no separate worker.
-- A job is claimed by setting locked_until; if the app stops mid-job, the
-- claim runs out and the job runs again, so handlers must be safe to repeat.
-- A finished job is deleted. A recurring job has a unique_key and runs again
-- every_seconds after it finishes, so it is never deleted. Migrations only add.

-- +goose Up
CREATE TABLE jobs (
    id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind          text        NOT NULL,
    payload       jsonb       NOT NULL DEFAULT '{}',
    -- Recurring jobs only: one row per key, and how often it runs.
    unique_key    text        UNIQUE,
    every_seconds integer     CHECK (every_seconds > 0),
    run_at        timestamptz NOT NULL DEFAULT now(),
    attempts      integer     NOT NULL DEFAULT 0,
    max_attempts  integer     NOT NULL DEFAULT 10 CHECK (max_attempts > 0),
    locked_until  timestamptz,
    last_error    text,
    -- Set when a one-off job used up its attempts. It stays for a person to read.
    failed_at     timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_due_idx ON jobs (run_at) WHERE failed_at IS NULL;
