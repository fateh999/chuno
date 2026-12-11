-- name: GalleryByLinkToken :one
-- The gallery a client link opens. A deleted gallery's link is gone at
-- once, like a link that never existed.
SELECT * FROM galleries WHERE link_token = $1 AND deleted_at IS NULL;

-- name: GalleryCover :one
-- The welcome screen's photo: the first photo of the first function.
SELECT p.key_1600, p.width, p.height
FROM photos p
JOIN gallery_functions f ON f.id = p.function_id
WHERE p.gallery_id = $1
ORDER BY f.position, p.filename, p.id
LIMIT 1;

-- name: OpenClientDevice :one
-- Records a phone opening the link. Returns whether it had started
-- selecting on an earlier visit.
INSERT INTO client_devices (gallery_id, device_id)
VALUES ($1, $2)
ON CONFLICT (gallery_id, device_id) DO UPDATE SET last_seen_at = now()
RETURNING (started_at IS NOT NULL)::boolean AS started;

-- name: StartClientDevice :execrows
-- The phone pressed Start selecting. 0 rows for a phone that never opened
-- the link.
UPDATE client_devices
SET started_at = coalesce(started_at, now()), last_seen_at = now()
WHERE gallery_id = $1 AND device_id = $2;

-- name: CountClientDevices :one
SELECT count(*) FROM client_devices WHERE gallery_id = $1;

-- name: SwipePhotos :many
-- A function's photos for swiping, with the selection's status of each.
-- The caller sorts them by filename in natural order.
SELECT p.id, p.filename, p.width, p.height, p.key_1600, p.key_3000,
    coalesce(k.status, 'unseen')::text AS status
FROM photos p
LEFT JOIN picks k ON k.photo_id = p.id
WHERE p.gallery_id = $1 AND p.function_id = $2;

-- name: SetPick :execrows
-- Sets a photo's status in the gallery's selection, unless a newer change
-- is already saved: the last swipe wins. 0 rows when the photo isn't in
-- the gallery or the saved change is newer.
INSERT INTO picks (photo_id, gallery_id, status, set_at, device_id)
SELECT p.id, p.gallery_id, @status, @set_at, @device_id
FROM photos p WHERE p.id = @photo_id AND p.gallery_id = @gallery_id
ON CONFLICT (photo_id) DO UPDATE
SET status = EXCLUDED.status, set_at = EXCLUDED.set_at, device_id = EXCLUDED.device_id, updated_at = now()
WHERE picks.set_at <= EXCLUDED.set_at;

-- name: AddPhotoView :exec
-- The phone swiped the photo. Seeing it again changes nothing.
INSERT INTO photo_views (photo_id, gallery_id, device_id)
SELECT p.id, p.gallery_id, @device_id
FROM photos p WHERE p.id = @photo_id AND p.gallery_id = @gallery_id
ON CONFLICT DO NOTHING;

-- name: AddActiveSeconds :exec
UPDATE client_devices SET active_seconds = active_seconds + @seconds, last_seen_at = now()
WHERE gallery_id = @gallery_id AND device_id = @device_id;

-- name: CountPicks :one
-- The shared selection's size: photos picked, over every phone.
SELECT count(*) FROM picks WHERE gallery_id = $1 AND status = 'picked';

-- name: FunctionsSeen :many
-- How many photos of each function the family has swiped.
SELECT p.function_id, count(*)::bigint AS seen
FROM picks k JOIN photos p ON p.id = k.photo_id
WHERE k.gallery_id = $1 AND k.status <> 'unseen'
GROUP BY p.function_id;

-- name: LockGalleryPicks :exec
-- Saves to one gallery's selection run one at a time, so two phones can't
-- both take the album's last place. Not FOR UPDATE: that would also block
-- adding photos to the gallery.
SELECT id FROM galleries WHERE id = $1 FOR NO KEY UPDATE;

-- name: PickOf :one
-- A photo's saved status and when the phone that set it made the change.
SELECT status, set_at FROM picks WHERE photo_id = @photo_id AND gallery_id = @gallery_id;

-- name: TouchClientDevice :exec
UPDATE client_devices SET last_seen_at = now() WHERE gallery_id = $1 AND device_id = $2;

-- name: CountPickingPhones :one
-- Phones picking now: ones that started selecting and were heard from in
-- the last minute (open phones check in every few seconds).
SELECT count(*) FROM client_devices
WHERE gallery_id = $1 AND started_at IS NOT NULL AND last_seen_at > now() - interval '1 minute';

-- name: PicksChangedSince :many
-- Picks saved after a time. The caller asks with some overlap: a save that
-- began before the phone last asked can finish after it.
SELECT photo_id, status FROM picks
WHERE gallery_id = @gallery_id AND updated_at > @since;

-- name: DatabaseNow :one
SELECT now()::timestamptz AS now;

-- name: ReviewPhotos :many
-- The gallery's photos for the review grid: those with a status, or every
-- photo when status is ''. The caller sorts them by function, then by
-- filename in natural order.
SELECT p.id, p.filename, p.width, p.height, p.key_400, p.key_1600, p.key_3000,
    p.function_id, f.position AS function_position,
    coalesce(k.status, 'unseen')::text AS status
FROM photos p
JOIN gallery_functions f ON f.id = p.function_id
LEFT JOIN picks k ON k.photo_id = p.id
WHERE p.gallery_id = @gallery_id
  AND (@status::text = '' OR coalesce(k.status, 'unseen') = @status::text);

-- name: CountMaybe :one
SELECT count(*) FROM picks WHERE gallery_id = $1 AND status = 'maybe';

-- name: SelectionProgress :one
-- For the gallery page while the family picks: photos in Maybe, photos any
-- phone swiped, and when a phone was last heard from (null before any).
SELECT
    (SELECT count(*) FROM picks k WHERE k.gallery_id = @gallery_id AND k.status = 'maybe')::bigint AS maybe,
    (SELECT count(DISTINCT v.photo_id) FROM photo_views v WHERE v.gallery_id = @gallery_id)::bigint AS seen,
    (SELECT max(d.last_seen_at) FROM client_devices d WHERE d.gallery_id = @gallery_id)::timestamptz AS last_activity;

-- name: SubmitGallery :one
-- The family sends the selection: it can't change until the studio
-- reopens it.
UPDATE galleries
SET status = 'submitted', submitted_at = now(), submitted_device_id = @device_id, updated_at = now()
WHERE id = @id AND status = 'shared' AND deleted_at IS NULL
RETURNING *;

-- name: SubmissionStats :one
-- For Selection sent and the gallery page: photos any phone swiped, phones
-- that opened the link, and the time they spent picking.
SELECT
    (SELECT count(DISTINCT v.photo_id) FROM photo_views v WHERE v.gallery_id = @gallery_id)::bigint AS seen,
    (SELECT count(*) FROM client_devices d WHERE d.gallery_id = @gallery_id)::bigint AS devices,
    (SELECT coalesce(sum(d.active_seconds), 0) FROM client_devices d WHERE d.gallery_id = @gallery_id)::bigint AS seconds;

-- name: LatestPicks :many
-- The newest picks, for the gallery page's thumbnails.
SELECT p.id, p.filename, p.width, p.height, p.key_400
FROM picks k JOIN photos p ON p.id = k.photo_id
WHERE k.gallery_id = @gallery_id AND k.status = 'picked'
ORDER BY k.set_at DESC, p.id
LIMIT @count;

-- name: ExportPicks :many
-- The selection for the album: picked and Maybe photos, with their
-- function and original size (to tell same-named files apart when copying
-- them). The caller sorts them by function, then filename in natural order.
SELECT f.name AS function, f.position, p.filename, p.original_bytes, k.status, k.set_at
FROM picks k
JOIN photos p ON p.id = k.photo_id
JOIN gallery_functions f ON f.id = p.function_id
WHERE k.gallery_id = @gallery_id AND k.status IN ('picked', 'maybe');

-- name: DownloadPhotos :many
-- What the family may download: every photo, or only the picked ones. The
-- caller sorts them by function, then filename in natural order.
SELECT p.id, f.name AS function, f.position, p.filename, p.format,
    p.key_1600, p.bytes_1600, p.key_3000, p.bytes_3000
FROM photos p
JOIN gallery_functions f ON f.id = p.function_id
LEFT JOIN picks k ON k.photo_id = p.id
WHERE p.gallery_id = @gallery_id AND (NOT @picks_only::boolean OR k.status = 'picked');

-- name: DownloadPhoto :one
-- One photo to download, with whether it's picked.
SELECT p.id, p.filename, p.format, p.key_1600, p.bytes_1600, p.key_3000, p.bytes_3000,
    coalesce(k.status, 'unseen')::text AS status
FROM photos p
LEFT JOIN picks k ON k.photo_id = p.id
WHERE p.id = @photo_id AND p.gallery_id = @gallery_id;
