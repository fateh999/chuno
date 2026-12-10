-- The studio watermark (Settings → Watermark). It is drawn on screen over
-- client photos, never into the files, so changing it changes every gallery
-- at once. A gallery only says whether it shows it (galleries.watermark).
-- Migrations only add.

-- +goose Up
ALTER TABLE studio_settings
    -- What it shows: both (logo + text), logo or text.
    ADD COLUMN watermark_content  text     NOT NULL DEFAULT 'both',
    -- The text. '' means the studio name in capitals.
    ADD COLUMN watermark_text     text     NOT NULL DEFAULT '',
    -- One of the 3×3 spots: top-left … bottom-right, center in the middle.
    ADD COLUMN watermark_position text     NOT NULL DEFAULT 'bottom-right',
    -- Repeat it across the whole photo instead of one spot.
    ADD COLUMN watermark_repeat   boolean  NOT NULL DEFAULT false,
    -- small, medium or large.
    ADD COLUMN watermark_size     text     NOT NULL DEFAULT 'medium',
    -- Percent, 10 to 100.
    ADD COLUMN watermark_opacity  smallint NOT NULL DEFAULT 70,
    -- white, black or studio (the theme colour).
    ADD COLUMN watermark_color    text     NOT NULL DEFAULT 'white';
