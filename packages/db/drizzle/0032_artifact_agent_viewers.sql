CREATE TABLE "library_artifact_agent_viewers" (
	"artifact_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"can_edit" boolean DEFAULT false NOT NULL,
	"from_version" integer NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_read_at" timestamp with time zone,
	CONSTRAINT "library_artifact_agent_viewers_artifact_id_agent_id_pk" PRIMARY KEY("artifact_id","agent_id")
);
--> statement-breakpoint
ALTER TABLE "library_artifact_versions" ADD COLUMN "author_agent_id" text;--> statement-breakpoint
ALTER TABLE "library_artifacts" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "library_artifact_agent_viewers" ADD CONSTRAINT "library_artifact_agent_viewers_artifact_id_library_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."library_artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "library_artifact_agent_viewers_agent_idx" ON "library_artifact_agent_viewers" USING btree ("agent_id");