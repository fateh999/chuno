-- name: UpsertGalleryFunction :one
-- A function by name, made on first use at the end of the gallery's list.
INSERT INTO gallery_functions (gallery_id, name, position)
VALUES ($1, $2, (SELECT coalesce(max(position), 0) + 1 FROM gallery_functions WHERE gallery_id = $1))
ON CONFLICT (gallery_id, name) DO UPDATE SET name = EXCLUDED.name
RETURNING id;

-- name: InsertPhoto :execrows
-- A photo whose copies are in the bucket. 0 rows when it was already
-- registered: a repeated request changes nothing.
INSERT INTO photos (
    id, gallery_id, function_id, filename, width, height, format,
    key_400, bytes_400, key_1600, bytes_1600, key_3000, bytes_3000, created_by,
    original_bytes
) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
ON CONFLICT (id) DO NOTHING;

-- name: GalleryFunctions :many
-- Each function of a gallery with its photo count, in gallery order. The
-- join names the gallery too, so it reads only this gallery's photos through
-- photos_gallery_idx, not every photo in the install.
SELECT f.id, f.name, f.position, count(p.id)::bigint AS photos
FROM gallery_functions f
LEFT JOIN photos p ON p.gallery_id = f.gallery_id AND p.function_id = f.id
WHERE f.gallery_id = $1
GROUP BY f.id
ORDER BY f.position, f.name;

-- name: UploadedPhotos :many
-- What a new upload skips: each photo's function, filename and original
-- size. Photos from before original sizes were kept never match.
SELECT f.name AS function, p.filename, p.original_bytes::bigint AS original_bytes
FROM photos p
JOIN gallery_functions f ON f.id = p.function_id
WHERE p.gallery_id = $1 AND p.original_bytes IS NOT NULL;

-- name: PhotoExists :one
-- Whether a photo id is taken, in any gallery.
SELECT EXISTS (SELECT 1 FROM photos WHERE id = $1);

-- name: CountGalleryPhotos :one
SELECT count(*) FROM photos WHERE gallery_id = $1;

-- name: MarkUploading :exec
UPDATE galleries SET last_upload_at = now() WHERE id = $1;

-- name: MarkUploadDone :exec
UPDATE galleries SET last_upload_at = NULL WHERE id = $1;

-- name: FunctionPhotos :many
-- A function's photos for the gallery page, with the family's pick. The
-- caller sorts them by filename in natural order (DSC_2 before DSC_10).
SELECT p.id, p.filename, p.width, p.height, p.key_400, p.key_1600, p.key_3000,
    COALESCE(k.status, 'unseen')::text AS status
FROM photos p
LEFT JOIN picks k ON k.photo_id = p.id
WHERE p.gallery_id = $1 AND p.function_id = $2;
