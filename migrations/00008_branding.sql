-- Studio branding. A studio is one schema, so its branding lives on the one
-- studio_settings row. Migrations only add.

-- +goose Up
ALTER TABLE studio_settings
    -- The theme colour picked, #RRGGBB. The app builds the theme from it.
    ADD COLUMN primary_color     text        NOT NULL DEFAULT '#9C2B5C',
    -- The logo's object key under the storage prefix, '' for none. It is in
    -- the bucket of logo_storage_id, which may be retired later.
    ADD COLUMN logo_key          text        NOT NULL DEFAULT '',
    -- image/png or image/svg+xml.
    ADD COLUMN logo_type         text        NOT NULL DEFAULT '',
    ADD COLUMN logo_storage_id   uuid        REFERENCES storage_configs (id),
    -- The number for "Message studio" buttons: + and digits, '' for none.
    ADD COLUMN whatsapp          text        NOT NULL DEFAULT '',
    ADD COLUMN show_made_with    boolean     NOT NULL DEFAULT true,
    -- Use the theme colour and logo in the photographer's dashboard too.
    ADD COLUMN dashboard_theme   boolean     NOT NULL DEFAULT true,
    -- When branding was first saved (the dashboard checklist).
    ADD COLUMN branding_saved_at timestamptz;
