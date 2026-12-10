-- name: LockMember :one
-- A member (never the owner), locked so two reset links made at once for
-- them can't both stay live.
SELECT * FROM users WHERE id = $1 AND role <> 'owner' FOR UPDATE;

-- name: RevokePendingResetLinks :exec
-- A new reset link replaces the member's older ones.
UPDATE reset_links SET revoked_at = now()
WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL;

-- name: CreateResetLink :one
INSERT INTO reset_links (user_id, token_hash, created_by, expires_at)
VALUES ($1, $2, $3, $4)
RETURNING *;

-- name: GetUsableResetLink :one
-- Who a reset link is for, if it can still be used. Never the owner: the
-- owner recovers with a setup code.
SELECT u.name, u.email, r.expires_at
FROM reset_links r JOIN users u ON u.id = r.user_id
WHERE r.token_hash = $1 AND r.used_at IS NULL AND r.revoked_at IS NULL AND r.expires_at > now()
  AND u.role <> 'owner';

-- name: ClaimResetLink :one
-- Marks the link used and returns its member. The row lock makes two resets
-- with one link wait for each other, and the second then finds it used.
UPDATE reset_links r SET used_at = now()
FROM users u
WHERE r.token_hash = $1 AND r.used_at IS NULL AND r.revoked_at IS NULL AND r.expires_at > now()
  AND u.id = r.user_id AND u.role <> 'owner'
RETURNING r.user_id;
