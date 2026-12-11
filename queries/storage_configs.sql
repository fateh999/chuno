-- name: GetCurrentStorageConfig :one
-- The connection new galleries use.
SELECT * FROM storage_configs WHERE retired_at IS NULL;

-- name: GetStorageConfig :one
SELECT * FROM storage_configs WHERE id = $1;

-- name: RetireStorageConfigs :exec
UPDATE storage_configs SET retired_at = now() WHERE retired_at IS NULL;

-- name: CreateStorageConfig :one
INSERT INTO storage_configs (source, provider, endpoint, region, bucket, prefix, access_key_id, secret_key_enc)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
RETURNING *;

-- name: UpdateStorageKeys :exec
-- New keys for the same bucket: galleries on this connection keep working.
UPDATE storage_configs
SET access_key_id = $2, secret_key_enc = $3, updated_at = now()
WHERE id = $1;

-- name: RecordStorageTest :one
-- failing_since keeps the time of the first failure in a row.
UPDATE storage_configs
SET tested_at = now(),
    test_write = $2, test_read = $3, test_delete = $4,
    failure = sqlc.arg(failure)::text,
    failure_detail = sqlc.arg(failure_detail)::text,
    failing_since = CASE
        WHEN sqlc.arg(failure)::text = '' THEN NULL
        ELSE coalesce(failing_since, now())
    END
WHERE id = $1
RETURNING *;

-- name: StorageUsage :one
-- Usage on the Storage card, from our own records: every copy of every photo
-- still in the bucket. Photos removed by the cleanup (#29) keep their rows
-- for the selection, but no longer count.
SELECT
    (SELECT coalesce(sum(p.bytes_400 + p.bytes_1600 + coalesce(p.bytes_3000, 0)), 0)
        FROM photos p JOIN galleries g ON g.id = p.gallery_id
        WHERE g.photos_removed_at IS NULL)::bigint AS bytes,
    (SELECT count(*) FROM photos p JOIN galleries g ON g.id = p.gallery_id
        WHERE g.photos_removed_at IS NULL)::bigint AS photos,
    (SELECT count(*) FROM galleries WHERE status <> 'closed' AND deleted_at IS NULL)::bigint AS galleries;

-- name: RekeyStorageConfigs :execrows
-- After a restore on a new install: the keys just used to reach the bucket
-- replace the stored ones for every app connection to it, so they work
-- under this install's SECRET_KEY.
UPDATE storage_configs
SET access_key_id = @access_key_id, secret_key_enc = @secret_key_enc, updated_at = now()
WHERE source = 'app' AND endpoint = @endpoint AND bucket = @bucket AND prefix = @prefix;
