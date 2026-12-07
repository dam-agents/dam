-- A channel action asked for in a person's Slack DM needs one durable row per
-- request: the one-shot capability the assistant's turn presents, the proposal
-- the card shows, and the outcome of the person's click. Without it a restart
-- or a second replica could apply one click twice or lose a card that was
-- posted, and the reserved agent id could not survive a crash between creating
-- the agent and binding its channel.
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
	"thread_ts" text,
	"binding_created_at" text NOT NULL,
	"card_ts" text,
	"reserved_agent_id" text,
	"change" jsonb,
	"status" text DEFAULT 'open' NOT NULL,
	"result_agent_id" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "slack_dm_proposals_handle_unique" UNIQUE("handle")
);
--> statement-breakpoint
CREATE INDEX "slack_dm_proposals_open_idx" ON "slack_dm_proposals" USING btree ("owner_sub","im_id","status");--> statement-breakpoint
CREATE INDEX "slack_dm_proposals_source_idx" ON "slack_dm_proposals" USING btree ("agent_id","im_id","source_ts");