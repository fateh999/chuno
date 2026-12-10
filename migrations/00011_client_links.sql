-- One client link per gallery: /s/<link_token>. The token is the only thing
-- that guards the gallery before a PIN, so it is long and random: the 122
-- random bits of a v4 UUID, written as 22 URL-safe base64 characters.
-- Existing galleries get one too. Migrations only add.

-- +goose Up
ALTER TABLE galleries
    ADD COLUMN link_token text NOT NULL UNIQUE DEFAULT rtrim(translate(
        encode(decode(replace(gen_random_uuid()::text, '-', ''), 'hex'), 'base64'),
        '+/', '-_'), '=');
