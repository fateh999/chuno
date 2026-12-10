-- name: CreateInvite :one
INSERT INTO invites (name, email, role, token_hash, created_by, expires_at)
VALUES ($1, $2, $3, $4, $5, $6)
RETURNING *;

-- name: RevokePendingInvitesForEmail :exec
-- A new invite replaces older pending ones for the same email.
UPDATE invites SET revoked_at = now()
WHERE lower(email) = lower(sqlc.arg(email)) AND used_at IS NULL AND revoked_at IS NULL;

-- name: ListPendingInvites :many
SELECT * FROM invites
WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > now()
ORDER BY created_at;

-- name: RevokeInvite :execrows
UPDATE invites SET revoked_at = now()
WHERE id = $1 AND used_at IS NULL AND revoked_at IS NULL;

-- name: GetUsableInvite :one
-- The invite behind a link, if it can still be used.
SELECT * FROM invites
WHERE token_hash = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now();

-- name: ClaimInvite :one
-- Marks the invite used. The row lock makes two joins with one link wait for
-- each other, and the second then finds it used.
UPDATE invites SET used_at = now()
WHERE token_hash = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()
RETURNING *;

-- name: SetInviteUser :exec
UPDATE invites SET user_id = $2 WHERE id = $1;

-- name: AnyInvites :one
SELECT EXISTS (SELECT 1 FROM invites);
