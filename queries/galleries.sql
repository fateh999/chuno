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

-- name: ShareGallery :one
-- The first share starts the link's expiry clock and moves a draft to
-- shared. Sharing again changes nothing. Closed galleries can't be shared.
UPDATE galleries
SET status = CASE WHEN status = 'draft' THEN 'shared' ELSE status END,
    first_shared_at = coalesce(first_shared_at, now()),
    updated_at = now()
WHERE id = $1 AND status <> 'closed'
RETURNING *;

-- name: ExtendGallery :one
-- Gives the link 7 more days. Before the first share the clock hasn't
-- started, so the link just gets 7 more days once shared. After it, the 7
-- days count from the later of now and the current expiry, so extending an
-- expired link opens it for 7 days from today.
UPDATE galleries
SET expiry_days = CASE
        WHEN first_shared_at IS NULL THEN expiry_days + 7
        ELSE greatest(expiry_days, ceil(extract(epoch FROM now() - first_shared_at) / 86400)::integer) + 7
    END,
    updated_at = now()
WHERE id = $1 AND status <> 'closed'
RETURNING *;
