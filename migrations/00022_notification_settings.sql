-- Each team member's choice for each kind of email notification, like
-- "selection_sent". No row means the kind's default: on. New kinds need no
-- migration. A table of its own, not columns on users: `SELECT * FROM users`
-- in the version still running during an update would break on a new column.

-- +goose Up
CREATE TABLE notification_settings (
    user_id uuid    NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    kind    text    NOT NULL,
    enabled boolean NOT NULL,
    PRIMARY KEY (user_id, kind)
);
