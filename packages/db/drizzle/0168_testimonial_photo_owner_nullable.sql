-- `owner_sub` was the uploading operator's sub, which nothing read even while it
-- was written. This release's code writes no uploader; it stays nullable for the
-- previous release, which writes one through the view in 0169, and goes with it.
ALTER TABLE "login_testimonial_photos" ALTER COLUMN "owner_sub" DROP NOT NULL;
