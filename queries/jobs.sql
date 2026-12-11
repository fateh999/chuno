-- name: EnqueueJob :exec
INSERT INTO jobs (kind, payload, run_at, max_attempts) VALUES ($1, $2, $3, $4);

-- name: ScheduleJob :exec
-- One row per recurring job. Starting again keeps the next run time.
INSERT INTO jobs (kind, unique_key, every_seconds, run_at) VALUES ($1, $2, $3, $4)
ON CONFLICT (unique_key) DO UPDATE SET every_seconds = excluded.every_seconds;

-- name: ClaimJob :one
-- The next due job that nobody holds, held until @locked_until.
UPDATE jobs SET locked_until = @locked_until, attempts = attempts + 1
WHERE id = (
    SELECT j.id FROM jobs j
    WHERE j.failed_at IS NULL AND j.run_at <= @now AND (j.locked_until IS NULL OR j.locked_until < @now)
      AND j.kind = ANY(@kinds::text[])
    ORDER BY j.run_at, j.id
    LIMIT 1
    FOR UPDATE SKIP LOCKED
)
RETURNING *;

-- name: DeleteJob :exec
DELETE FROM jobs WHERE id = $1;

-- name: RescheduleJob :exec
-- A recurring job's next run, or a failed job's retry. failed_at set means give up.
UPDATE jobs SET run_at = @run_at, locked_until = NULL, last_error = @last_error,
    attempts = CASE WHEN @reset_attempts::boolean THEN 0 ELSE attempts END,
    failed_at = @failed_at
WHERE id = @id;

-- name: GetJob :one
SELECT * FROM jobs WHERE id = $1;

-- name: ListJobs :many
SELECT * FROM jobs ORDER BY id;

-- name: JobsActive :one
-- Whether a job of these kinds is running now, or queued and not yet tried.
SELECT EXISTS (
    SELECT 1 FROM jobs
    WHERE kind = ANY(@kinds::text[]) AND failed_at IS NULL
      AND (locked_until > @now OR (unique_key IS NULL AND attempts = 0))
)::boolean;

-- name: RetryJobsNow :execrows
-- Moves the waiting one-off jobs of a kind to now, instead of adding another.
UPDATE jobs SET run_at = least(run_at, @now)
WHERE kind = @kind AND unique_key IS NULL AND failed_at IS NULL;
