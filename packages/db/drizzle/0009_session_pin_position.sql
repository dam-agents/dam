-- The user's own order of their pinned Sessions inside one Agent. Nullable on
-- purpose, with no backfill: a pin made before this column existed has no
-- position, and the api-server ranks those first, oldest pin first. A new pin
-- gets the next position, so it lands at the bottom.
ALTER TABLE "session_pins" ADD COLUMN "position" integer;
