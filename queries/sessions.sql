-- name: CreateSession :one
INSERT INTO sessions (user_id, ip, device_label, user_agent, city)
VALUES ($1, $2, $3, $4, $5)
RETURNING id;

-- name: TouchSession :one
-- Returns the session's user if the session is live, and marks it used.
UPDATE sessions SET last_seen_at = now()
FROM users
WHERE sessions.id = sqlc.arg(id)
  AND sessions.revoked_at IS NULL
  AND sessions.last_seen_at > now() - make_interval(secs => sqlc.arg(lifetime_seconds)::float8)
  AND users.id = sessions.user_id
RETURNING users.id, users.name, users.email, users.role;

-- name: RevokeSession :exec
UPDATE sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL;

-- name: ListUserSessions :many
-- A user's live sessions, most recently used first.
SELECT id, device_label, city, last_seen_at FROM sessions
WHERE user_id = sqlc.arg(user_id)
  AND revoked_at IS NULL
  AND last_seen_at > now() - make_interval(secs => sqlc.arg(lifetime_seconds)::float8)
ORDER BY last_seen_at DESC, created_at DESC;

-- name: RevokeUserSession :execrows
UPDATE sessions SET revoked_at = now()
WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL;

-- name: RevokeOtherSessions :exec
-- Logs a user out everywhere except the session keep.
UPDATE sessions SET revoked_at = now()
WHERE user_id = sqlc.arg(user_id) AND id <> sqlc.arg(keep) AND revoked_at IS NULL;

-- name: RevokeAllUserSessions :exec
UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL;
