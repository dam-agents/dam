-- The login page's testimonial photos get a home of their own: they were kept in
-- `avatar_images`, the image store of the agent avatars removed in #6951. The
-- table is renamed, not copied, so every `login_testimonials.photo_id` keeps
-- naming the same row and no photo is rewritten; the view in 0169 answers the
-- previous release on the old name.
ALTER TABLE "avatar_images" RENAME TO "login_testimonial_photos";