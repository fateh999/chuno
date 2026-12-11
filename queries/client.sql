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
