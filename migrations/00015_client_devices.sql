-- The phones that opened a gallery's client link. Migrations only add.

-- +goose Up
-- The phone makes a random ID and keeps it, so it counts once however often
-- it comes back. The gallery page counts these as devices.
CREATE TABLE client_devices (
    gallery_id   uuid        NOT NULL REFERENCES galleries (id) ON DELETE CASCADE,
    device_id    uuid        NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    -- When the phone first pressed Start selecting. Phones that started see
    -- Welcome back when they return.
    started_at   timestamptz,
    PRIMARY KEY (gallery_id, device_id)
);
