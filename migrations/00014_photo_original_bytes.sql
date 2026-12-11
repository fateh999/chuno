-- The original file's size, so a folder dropped again (or picked again after
-- the tab closed) skips photos that are already in: a photo is the same when
-- its function, filename and original size match. Filenames alone repeat
-- across cameras, so there is no unique index. Empty for photos uploaded
-- before this column existed. Migrations only add.

-- +goose Up
ALTER TABLE photos ADD COLUMN original_bytes bigint CHECK (original_bytes > 0);
