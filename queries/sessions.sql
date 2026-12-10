-- name: CreateSession :one
INSERT INTO sessions (user_id, ip)
VALUES ($1, $2)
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
