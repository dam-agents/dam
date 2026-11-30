-- The login page's testimonial photos get a home of their own: they were kept in
-- `avatar_images`, which stored the agent avatar uploads removed in #6951. The
-- id stays the SHA-256 of the PNG, so every `login_testimonials.photo_id` keeps
-- naming the same photo. The previous table is copied, not moved: an older
-- api-server replica during a rollout, and a rollback to the previous release,
-- read it, and the release after this one drops it.
CREATE TABLE "login_testimonial_photos" (
	"id" text PRIMARY KEY NOT NULL,
	"png" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
