-- Nightly backups to the studio's bucket (#26). The backups themselves are
-- files in the bucket's backups/ folder; this keeps what the Backups card
-- shows. Migrations only add.

-- +goose Up
ALTER TABLE studio_settings
    -- The card's on/off for the nightly backup. BACKUPS_ENABLED=false turns
    -- backups off for the whole install, whatever this says.
    ADD COLUMN backups_on        boolean     NOT NULL DEFAULT true,
    -- The last backup that reached the bucket, and its size in bytes.
    ADD COLUMN last_backup_at    timestamptz,
    ADD COLUMN last_backup_bytes bigint      NOT NULL DEFAULT 0,
    -- Why the last backup failed, for the card; '' once one succeeds.
    ADD COLUMN backup_error      text        NOT NULL DEFAULT '',
    ADD COLUMN backup_failed_at  timestamptz;
