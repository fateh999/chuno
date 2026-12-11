-- Automatic photo cleanup (#29). A daily job removes a gallery's photos from
-- its bucket 7 days after the family submits, or 14 days after the link
-- expires, whichever comes first. The photo rows stay, so the selection and
-- the CSV keep their filenames; only the bucket's files go. This records
-- when they went. Migrations only add.

-- +goose Up
ALTER TABLE galleries ADD COLUMN photos_removed_at timestamptz;
