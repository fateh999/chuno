-- name: GetStudioSettings :one
SELECT * FROM studio_settings;

-- name: SetStudioName :exec
UPDATE studio_settings SET name = $1, updated_at = now();

-- name: SaveBranding :exec
UPDATE studio_settings
SET name = $1, primary_color = $2, whatsapp = $3, show_made_with = $4, dashboard_theme = $5,
    logo_key = $6, logo_type = $7, logo_storage_id = $8,
    branding_saved_at = coalesce(branding_saved_at, now()), updated_at = now();

-- name: SaveWatermark :exec
UPDATE studio_settings
SET watermark_content = $1, watermark_text = $2, watermark_position = $3, watermark_repeat = $4,
    watermark_size = $5, watermark_opacity = $6, watermark_color = $7, updated_at = now();

-- name: SetBackupsOn :exec
UPDATE studio_settings SET backups_on = $1, updated_at = now();

-- name: RecordBackup :exec
UPDATE studio_settings SET last_backup_at = $1, last_backup_bytes = $2, backup_error = '', backup_failed_at = NULL;

-- name: RecordBackupFailure :exec
UPDATE studio_settings SET backup_error = $1, backup_failed_at = $2;
