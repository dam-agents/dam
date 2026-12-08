-- A channel action asked for in a person's Slack DM needs one durable row per
-- request, from the capability that lets the assistant propose it to the outcome
-- of the person's click. One row per source message, ever: a redelivery cannot
-- mint a second capability after the first was spent, and an edit, a rebind, a
-- relink or a click on another message leaves the offer unable to commit. The
-- identities the card was drawn under are stored with it, as generations, and the
-- decision the first click gave, so the one transaction that applies the change
-- re-checks both on its own connection.
--
-- A person's identity also needs a counter of its own, outliving the link row it
-- counts: every write that changes who holds it, or which workspace proves it,
-- increments it, so an unlink and a relink cannot return an old card to life.
CREATE TABLE "identity_link_generations" (
	"provider" text NOT NULL,
	"external_user_id" text NOT NULL,
	"generation" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_link_generations_provider_external_user_id_pk" PRIMARY KEY("provider","external_user_id")
);
--> statement-breakpoint
CREATE TABLE "slack_dm_proposals" (
	"id" text PRIMARY KEY NOT NULL,
	"handle" text,
	"kind" text NOT NULL,
	"owner_sub" text NOT NULL,
	"agent_id" text NOT NULL,
	"team_id" text NOT NULL,
	"im_id" text NOT NULL,
	"slack_user_id" text NOT NULL,
	"source_ts" text NOT NULL,
	"revision" text NOT NULL,
	"thread_ts" text,
	"binding_generation" text NOT NULL,
	"link_generation" text NOT NULL,
	"card_ts" text,
	"reserved_agent_id" text,
	"change" jsonb,
	"status" text DEFAULT 'open' NOT NULL,
	"decision" text,
	"claim_token" text,
	"claimed_at" timestamp with time zone,
	"proposed_at" timestamp with time zone,
	"notified" boolean DEFAULT false NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "slack_dm_proposals_handle_unique" UNIQUE("handle")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "slack_dm_proposals_source_idx" ON "slack_dm_proposals" USING btree ("agent_id","im_id","source_ts");--> statement-breakpoint
CREATE INDEX "slack_dm_proposals_open_idx" ON "slack_dm_proposals" USING btree ("owner_sub","team_id","im_id","status");--> statement-breakpoint
CREATE INDEX "slack_dm_proposals_created_idx" ON "slack_dm_proposals" USING btree ("created_at");