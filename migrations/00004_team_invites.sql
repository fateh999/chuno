-- Team invites. The owner makes a one-time link; only a hash of its token is
-- stored, so a database copy can't be used to join. Migrations only add.

-- +goose Up
CREATE TABLE invites (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    name       text        NOT NULL,
    email      text        NOT NULL,
    role       text        NOT NULL,
    -- SHA-256 of the link's token.
    token_hash bytea       NOT NULL,
    created_by uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    used_at    timestamptz,
    revoked_at timestamptz,
    -- The account made with this invite.
    user_id    uuid        REFERENCES users (id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX invites_token_hash_key ON invites (token_hash);
CREATE INDEX invites_pending_idx ON invites (created_at) WHERE used_at IS NULL AND revoked_at IS NULL;
