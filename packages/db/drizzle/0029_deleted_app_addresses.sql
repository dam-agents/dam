-- Keep only deleted App addresses so shared links can explain that the App is gone.
CREATE TABLE "environment_tombstones" (
	"host" text PRIMARY KEY NOT NULL,
	"endpoints" jsonb NOT NULL
);
