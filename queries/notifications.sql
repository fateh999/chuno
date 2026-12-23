-- name: ListNotificationSettings :many
-- The kinds a member changed; the others are on.
SELECT kind, enabled FROM notification_settings WHERE user_id = $1;

-- name: SetNotificationSetting :exec
INSERT INTO notification_settings (user_id, kind, enabled) VALUES ($1, $2, $3)
ON CONFLICT (user_id, kind) DO UPDATE SET enabled = excluded.enabled;

-- name: NotificationRecipients :many
-- Who gets one kind of email: members in these roles, unless they turned
-- that kind off. Owner first.
SELECT u.id, u.name, u.email
FROM users u
LEFT JOIN notification_settings n ON n.user_id = u.id AND n.kind = sqlc.arg(kind)
WHERE u.role = ANY(sqlc.arg(roles)::text[]) AND coalesce(n.enabled, true)
ORDER BY u.role = 'owner' DESC, u.created_at;
