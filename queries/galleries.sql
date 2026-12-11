-- name: CreateGallery :one
INSERT INTO galleries (
    name, event_type, event_date, album_limit, expiry_days,
    pin_enabled, watermark, full_quality, downloads, storage_config_id, created_by, pin
) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
RETURNING *;

-- name: GetGallery :one
-- A deleted gallery is gone for everyone, while its files are removed.
SELECT * FROM galleries WHERE id = $1 AND deleted_at IS NULL;

-- name: ListGalleries :many
-- Newest first, with the size of each selection.
SELECT sqlc.embed(g),
    (SELECT count(*) FROM photos p WHERE p.gallery_id = g.id)::bigint AS photos,
    (SELECT count(*) FROM picks k WHERE k.gallery_id = g.id AND k.status = 'picked')::bigint AS picks
FROM galleries g
WHERE g.deleted_at IS NULL
ORDER BY g.created_at DESC, g.id;

-- name: LockGalleries :exec
-- Makes gallery creations in one studio wait for each other, so two at once
-- can't both pass the active galleries limit. Reads still go ahead.
LOCK TABLE galleries IN SHARE ROW EXCLUSIVE MODE;

-- name: CountActiveGalleries :one
-- Galleries that count towards MAX_ACTIVE_GALLERIES: all but closed and
-- deleted ones.
SELECT count(*) FROM galleries WHERE status <> 'closed' AND deleted_at IS NULL;

-- name: ShareGallery :one
-- The first share starts the link's expiry clock and moves a draft to
-- shared. Sharing again changes nothing. Closed galleries can't be shared.
UPDATE galleries
SET status = CASE WHEN status = 'draft' THEN 'shared' ELSE status END,
    first_shared_at = coalesce(first_shared_at, now()),
    updated_at = now()
WHERE id = $1 AND status <> 'closed' AND deleted_at IS NULL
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
WHERE id = $1 AND status <> 'closed' AND deleted_at IS NULL
RETURNING *;

-- name: UpdateGallerySettings :one
UPDATE galleries
SET album_limit = @album_limit, allow_maybe = @allow_maybe, expiry_days = @expiry_days,
    pin_enabled = @pin_enabled, pin = @pin, watermark = @watermark,
    full_quality = @full_quality, downloads = @downloads, updated_at = now()
WHERE id = @id AND status <> 'closed' AND deleted_at IS NULL
RETURNING *;

-- name: CloseGallery :one
-- Closes selections: the link stops working, picks are kept.
UPDATE galleries SET status = 'closed', updated_at = now()
WHERE id = $1 AND deleted_at IS NULL
RETURNING *;

-- name: MarkGalleryDeleted :one
-- Hides a gallery until the delete job removes it.
UPDATE galleries SET deleted_at = now(), updated_at = now()
WHERE id = $1 AND deleted_at IS NULL
RETURNING *;

-- name: GetDeletedGallery :one
SELECT * FROM galleries WHERE id = $1 AND deleted_at IS NOT NULL;

-- name: RemoveDeletedGallery :exec
-- Last step of a delete, once its files are gone. Photos go with it.
DELETE FROM galleries WHERE id = $1 AND deleted_at IS NOT NULL;

-- name: ReopenGallery :one
-- The family can change a submitted selection again. Picks are kept, and
-- the link gets 3 more days, counted like ExtendGallery's 7.
UPDATE galleries
SET status = 'shared',
    submitted_at = NULL,
    submitted_device_id = NULL,
    expiry_days = greatest(expiry_days, ceil(extract(epoch FROM now() - first_shared_at) / 86400)::integer) + 3,
    updated_at = now()
WHERE id = $1 AND status = 'submitted' AND deleted_at IS NULL
RETURNING *;

-- name: SeeSubmission :exec
-- Someone on the team opened the gallery page: its submit isn't New.
UPDATE galleries SET submission_seen_at = now()
WHERE id = $1 AND status = 'submitted'
    AND (submission_seen_at IS NULL OR submission_seen_at < submitted_at);

-- name: PhotosDue :many
-- Galleries whose photos are due for removal at @now and not yet removed:
-- 7 days after the family submitted, or 14 days after the link expired,
-- whichever comes first. A reopen clears submitted_at and an extend moves
-- the expiry, so both push removal out. A closed gallery keeps its
-- submitted_at and its expiry, so the same rules apply. Galleries with an
-- upload going on (links signed after @uploads_before) wait a day.
SELECT id, storage_config_id
FROM galleries
WHERE photos_removed_at IS NULL AND deleted_at IS NULL
    AND (
        submitted_at + interval '7 days' <= sqlc.arg(now)::timestamptz
        OR first_shared_at + make_interval(days => expiry_days + 14) <= sqlc.arg(now)::timestamptz
    )
    AND (last_upload_at IS NULL OR last_upload_at <= @uploads_before::timestamptz)
ORDER BY id;

-- name: MarkPhotosRemoved :exec
-- Last step of a cleanup, once the gallery's files are gone from the bucket.
UPDATE galleries SET photos_removed_at = @removed_at::timestamptz
WHERE id = @id AND photos_removed_at IS NULL;
