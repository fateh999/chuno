-- Gallery settings (#14). Migrations only add.
--
-- allow_maybe: the family can park photos as "Maybe" to decide later.
-- pin: the 4-digit code the family enters when pin_enabled is on. It is
-- shown to the photographer in plain text, so it is stored as is. A gallery
-- with pin_enabled always has one; it is kept when the PIN is turned off, so
-- turning it back on brings the same code.
-- deleted_at: the photographer deleted the gallery. It is hidden at once; a
-- background job removes its files from the bucket, then the row.

-- +goose Up
ALTER TABLE galleries
    ADD COLUMN allow_maybe boolean NOT NULL DEFAULT true,
    ADD COLUMN pin text CHECK (pin ~ '^[0-9]{4}$'),
    ADD COLUMN deleted_at timestamptz;

-- Galleries made with a PIN before this had no code yet.
UPDATE galleries SET pin = lpad(floor(random() * 10000)::integer::text, 4, '0')
WHERE pin_enabled AND pin IS NULL;

ALTER TABLE galleries
    ADD CONSTRAINT galleries_pin_set CHECK (NOT pin_enabled OR pin IS NOT NULL);
