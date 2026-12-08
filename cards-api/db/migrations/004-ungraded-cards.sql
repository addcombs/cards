-- Ungraded (raw) cards share the cards table with the PSA-graded ones, told apart by graded: existing and
-- migration-added cards are graded; admins add, edit and delete ungraded cards in the app. An ungraded card
-- has no cert number or grade, and a photo_id (ungraded-<id>) only once its photos are uploaded by
-- scripts\upload-card-photos.ps1 from photos\ungraded-<id>-front.jpg and -back.jpg. Condition, quantity,
-- estimated value (USD, each) and notes are for ungraded cards.

ALTER TABLE ${schema}.cards ALTER COLUMN photo_id DROP NOT NULL;
ALTER TABLE ${schema}.cards ADD COLUMN IF NOT EXISTS graded          boolean       NOT NULL DEFAULT true;
ALTER TABLE ${schema}.cards ADD COLUMN IF NOT EXISTS card_condition  varchar(20);
ALTER TABLE ${schema}.cards ADD COLUMN IF NOT EXISTS quantity        integer       NOT NULL DEFAULT 1 CHECK (quantity >= 1);
ALTER TABLE ${schema}.cards ADD COLUMN IF NOT EXISTS estimated_value numeric(10,2) CHECK (estimated_value >= 0);
ALTER TABLE ${schema}.cards ADD COLUMN IF NOT EXISTS notes           varchar(2000);
