-- Page data and snapshots of interactive pages. A page reads its content
-- from named pieces the platform keeps beside the artifact's versions, so a
-- public snapshot can show the whole page without the Agent. Only the latest
-- snapshot is kept, as a list of the pieces' objects at that moment; the due
-- table holds the debounce state of the next snapshot.
CREATE TABLE "library_artifact_pieces" (
	"artifact_id" text NOT NULL,
	"name" text NOT NULL,
	"storage_ref" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "library_artifact_pieces_artifact_id_name_pk" PRIMARY KEY("artifact_id","name")
);
--> statement-breakpoint
CREATE TABLE "library_artifact_snapshots" (
	"artifact_id" text PRIMARY KEY NOT NULL,
	"version" integer NOT NULL,
	"storage_ref" text NOT NULL,
	"pieces" jsonb NOT NULL,
	"taken_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "library_artifact_snapshots_due" (
	"artifact_id" text PRIMARY KEY NOT NULL,
	"first_change_at" timestamp with time zone NOT NULL,
	"last_change_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "library_artifact_pieces" ADD CONSTRAINT "library_artifact_pieces_artifact_id_library_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."library_artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_artifact_snapshots" ADD CONSTRAINT "library_artifact_snapshots_artifact_id_library_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."library_artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_artifact_snapshots_due" ADD CONSTRAINT "library_artifact_snapshots_due_artifact_id_library_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."library_artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "library_artifact_snapshots_due_first_idx" ON "library_artifact_snapshots_due" USING btree ("first_change_at");--> statement-breakpoint
CREATE INDEX "library_artifact_snapshots_due_last_idx" ON "library_artifact_snapshots_due" USING btree ("last_change_at");