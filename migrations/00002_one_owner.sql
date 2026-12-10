-- Only one owner per studio, enforced by the database so two setup requests
-- at the same moment can't both create one. Migrations only add.

-- +goose Up
CREATE UNIQUE INDEX users_one_owner ON users ((true)) WHERE role = 'owner';
