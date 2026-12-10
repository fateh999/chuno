-- name: RetireRecoveryCodes :exec
-- Ends every unused code, once a recovery has worked.
UPDATE recovery_codes SET used_at = now() WHERE used_at IS NULL;

-- name: CreateRecoveryCode :exec
INSERT INTO recovery_codes (code_hash, expires_at) VALUES ($1, $2);

-- name: CountLiveRecoveryCodes :one
-- Unused codes that haven't expired yet.
SELECT count(*) FROM recovery_codes WHERE used_at IS NULL AND expires_at > now();

-- name: ListLiveRecoveryCodes :many
-- Every unused, unexpired code. Asking for a new code never ends the
-- others, so someone else asking can't cancel the owner's code.
SELECT * FROM recovery_codes WHERE used_at IS NULL AND expires_at > now() ORDER BY created_at DESC;

-- name: UseRecoveryCode :execrows
-- Marks a code used. 0 rows means another request used it first.
UPDATE recovery_codes SET used_at = now() WHERE id = $1 AND used_at IS NULL;
