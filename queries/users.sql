-- name: CountUsers :one
SELECT count(*) FROM users;

-- name: CreateUser :one
INSERT INTO users (name, email, password_hash, role)
VALUES ($1, $2, $3, $4)
RETURNING *;

-- name: GetUserByEmail :one
SELECT * FROM users WHERE lower(email) = lower(sqlc.arg(email));

-- name: GetUserByID :one
SELECT * FROM users WHERE id = $1;

-- name: GetOwner :one
SELECT * FROM users WHERE role = 'owner';

-- name: UpdateUserProfile :exec
UPDATE users SET name = $2, email = $3 WHERE id = $1;

-- name: UpdateUserPassword :exec
UPDATE users SET password_hash = $2 WHERE id = $1;

-- name: ListMembers :many
-- Everyone on the team, owner first, with when they last used the app.
SELECT u.id, u.name, u.email, u.role, u.created_at,
       (SELECT max(s.last_seen_at) FROM sessions s WHERE s.user_id = u.id)::timestamptz AS last_seen_at
FROM users u
ORDER BY u.role = 'owner' DESC, u.created_at;

-- name: SetMemberRole :execrows
-- The owner's role never changes here.
UPDATE users SET role = sqlc.arg(role) WHERE id = sqlc.arg(id) AND role <> 'owner';

-- name: DeleteMember :execrows
-- Removes a member and, through ON DELETE CASCADE, their sessions. Never the
-- owner.
DELETE FROM users WHERE id = $1 AND role <> 'owner';
