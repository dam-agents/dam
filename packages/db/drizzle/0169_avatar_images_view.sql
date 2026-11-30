-- The testimonial photos are named for what they are, so `avatar_images` is
-- renamed rather than copied: every `login_testimonials.photo_id` keeps naming
-- the same row. A replica of the previous release still reads, writes and sweeps
-- that name, so it answers here: the view is auto-updatable, and the previous
-- release's insert with `on conflict do nothing`, its select and its delete with
-- `returning` all go through it. `owner_sub` is what it writes there; nothing
-- reads it. The release after the next drops the view and the column, once no
-- replica of that release runs.
CREATE VIEW "avatar_images" AS
SELECT "id", "png", "owner_sub", "created_at" FROM "login_testimonial_photos";
