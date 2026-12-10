-- name: GetStudioSettings :one
SELECT * FROM studio_settings;

-- name: SetStudioName :exec
UPDATE studio_settings SET name = $1, updated_at = now();
