-- name: GetEmailSettings :one
SELECT * FROM email_settings;

-- name: SaveEmailSettings :exec
INSERT INTO email_settings (api_url, from_address, api_key_enc, key_hint) VALUES ($1, $2, $3, $4)
ON CONFLICT (id) DO UPDATE SET api_url = excluded.api_url, from_address = excluded.from_address,
    api_key_enc = excluded.api_key_enc, key_hint = excluded.key_hint, updated_at = now();

-- name: DeleteEmailSettings :exec
DELETE FROM email_settings;
