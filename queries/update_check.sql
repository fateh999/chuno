-- name: GetUpdateCheck :one
SELECT * FROM update_check;

-- name: SaveUpdateCheck :exec
-- GitHub's answer. Keeps the dismissed version, so a closed banner stays closed.
INSERT INTO update_check (latest_version, release_url, checked_at) VALUES ($1, $2, now())
ON CONFLICT (id) DO UPDATE
SET latest_version = excluded.latest_version, release_url = excluded.release_url, checked_at = excluded.checked_at;

-- name: DismissUpdate :exec
UPDATE update_check SET dismissed_version = $1;
