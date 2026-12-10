-- name: GetStudioSettings :one
SELECT * FROM studio_settings;

-- name: SetStudioName :exec
UPDATE studio_settings SET name = $1, updated_at = now();

-- name: SaveBranding :exec
UPDATE studio_settings
SET name = $1, primary_color = $2, whatsapp = $3, show_made_with = $4, dashboard_theme = $5,
    logo_key = $6, logo_type = $7, logo_storage_id = $8,
    branding_saved_at = coalesce(branding_saved_at, now()), updated_at = now();
