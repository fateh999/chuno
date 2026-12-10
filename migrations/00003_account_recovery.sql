-- Devices on the Account page, and owner recovery codes. Migrations only add.

-- +goose Up
-- The browser's User-Agent and, when a trusted proxy sends one, the city, both
-- recorded at login. device_label (from 00001) holds "Chrome on Mac".
ALTER TABLE sessions ADD COLUMN user_agent text NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN city text NOT NULL DEFAULT '';

-- Owner recovery codes. Only a SHA-256 of the code is kept. A code works once,
-- until expires_at, and asking for a new one retires the old ones.
CREATE TABLE recovery_codes (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    code_hash  bytea       NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    used_at    timestamptz
);
