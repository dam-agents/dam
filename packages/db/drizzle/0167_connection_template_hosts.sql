-- What the api-server last saw of each Connection Template's injections. A
-- Connection keeps the injections it was made with, in its row and in its
-- Secret, so a host a Template injects on since then reached it only through
-- a script a person ran by hand. At each start the api-server now brings every
-- Connection to its Template; this record tells a host the Template dropped,
-- which its Connections lose, from one a Connection has from its own settings,
-- which it keeps.
CREATE TABLE "connection_template_hosts" (
	"template_id" text PRIMARY KEY NOT NULL,
	"hosts" jsonb NOT NULL,
	"dropped_hosts" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
