-- The family sends their picks (#21). Migrations only add.

-- +goose Up
-- The phone that sent the selection: it gets Selection sent, the other
-- phones get Your family already submitted.
ALTER TABLE galleries ADD COLUMN submitted_device_id uuid;
-- When someone on the team last opened the gallery page. A submit after it
-- shows New on the dashboard.
ALTER TABLE galleries ADD COLUMN submission_seen_at timestamptz;

