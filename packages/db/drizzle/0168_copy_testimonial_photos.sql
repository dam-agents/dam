-- Every photo goes with the testimonials, including one an operator uploaded but
-- has not saved onto a testimonial yet: a photo is stored under the SHA-256 of
-- its bytes, so the copy keeps the id a `login_testimonials.photo_id` already
-- names and the sweep can still tell which photos nobody shows.
INSERT INTO "login_testimonial_photos" ("id", "png", "created_at")
SELECT "id", "png", "created_at" FROM "avatar_images"
ON CONFLICT DO NOTHING;
