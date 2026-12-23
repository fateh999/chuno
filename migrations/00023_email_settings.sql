-- The email service set on the Email settings page, when the server settings
-- (RESEND_API_KEY) don't set one. One row at most. Migrations only add.

-- +goose Up
CREATE TABLE email_settings (
    id           boolean     PRIMARY KEY DEFAULT true CHECK (id),
    -- The service's address: Resend's, or another with the same API.
    api_url      text        NOT NULL,
    -- Who the emails come from, like "Marigold Studio <photos@example.com>".
    from_address text        NOT NULL,
    -- The API key, AES-256-GCM under a key derived from SECRET_KEY.
    api_key_enc  bytea       NOT NULL,
    -- The key's last 4 characters, to show which key is saved.
    key_hint     text        NOT NULL,
    updated_at   timestamptz NOT NULL DEFAULT now()
);
