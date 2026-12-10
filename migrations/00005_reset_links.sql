-- Password reset links for team members. The owner makes a one-time link for
-- a member; only a hash of its token is stored, like invites. Migrations only
-- add.

-- +goose Up
CREATE TABLE reset_links (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    -- The member whose password the link sets. Removing them removes it.
    user_id    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    -- SHA-256 of the link's token.
    token_hash bytea       NOT NULL,
    created_by uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    used_at    timestamptz,
    revoked_at timestamptz
);
CREATE UNIQUE INDEX reset_links_token_hash_key ON reset_links (token_hash);
CREATE INDEX reset_links_pending_idx ON reset_links (user_id) WHERE used_at IS NULL AND revoked_at IS NULL;
