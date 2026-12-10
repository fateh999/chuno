-- name: RetireRecoveryCodes :exec
-- Ends every unused code, before a new one is made.
UPDATE recovery_codes SET used_at = now() WHERE used_at IS NULL;

-- name: CreateRecoveryCode :exec
INSERT INTO recovery_codes (code_hash, expires_at) VALUES ($1, $2);

-- name: GetRecoveryCode :one
-- The newest unused code. The app checks it and its expiry.
SELECT * FROM recovery_codes WHERE used_at IS NULL ORDER BY created_at DESC LIMIT 1;

-- name: UseRecoveryCode :execrows
-- Marks a code used. 0 rows means another request used it first.
UPDATE recovery_codes SET used_at = now() WHERE id = $1 AND used_at IS NULL;
