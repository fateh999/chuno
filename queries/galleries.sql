-- name: CreateGallery :one
INSERT INTO galleries (
    name, event_type, event_date, album_limit, expiry_days,
    pin_enabled, watermark, full_quality, downloads, storage_config_id, created_by
) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
RETURNING *;

-- name: GetGallery :one
SELECT * FROM galleries WHERE id = $1;

-- name: ListGalleries :many
-- Newest first. There is no picks table yet: #18 replaces that zero with a
-- count over it.
SELECT sqlc.embed(g),
    (SELECT count(*) FROM photos p WHERE p.gallery_id = g.id)::bigint AS photos,
    0::bigint AS picks
FROM galleries g
ORDER BY g.created_at DESC, g.id;

-- name: LockGalleries :exec
-- Makes gallery creations in one studio wait for each other, so two at once
-- can't both pass the active galleries limit. Reads still go ahead.
LOCK TABLE galleries IN SHARE ROW EXCLUSIVE MODE;

-- name: CountActiveGalleries :one
-- Galleries that count towards MAX_ACTIVE_GALLERIES: all but closed ones.
SELECT count(*) FROM galleries WHERE status <> 'closed';
