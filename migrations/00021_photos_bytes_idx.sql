-- The Storage card's usage adds up the size of every stored photo. This index
-- holds each photo's sizes by gallery, so Postgres reads them from the index
-- alone, and skips galleries whose photos the cleanup removed. Migrations
-- only add.

-- +goose Up
CREATE INDEX photos_bytes_idx ON photos (gallery_id) INCLUDE (bytes_400, bytes_1600, bytes_3000);
