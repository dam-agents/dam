-- Slack agent icons are PNGs committed in the public repository, so the URLs of
-- avatars uploaded to ImgBB are no longer read. An api-server of the previous
-- release that still runs during the roll logs a failed lookup and uploads.
DROP TABLE "public_image_urls" CASCADE;
