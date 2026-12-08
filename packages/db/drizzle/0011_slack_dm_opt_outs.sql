-- Disconnect on the Slack Home tab leaves this mark behind: a person who closed
-- their DM with the app is not paired back by their mailbox, by the one-click
-- proof or by an explicit connect, and only a completed Get started bind removes
-- it. With no rows here, every one of those paths behaves as it did before.
CREATE TABLE "slack_dm_opt_outs" (
	"team_id" text NOT NULL,
	"slack_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "slack_dm_opt_outs_team_id_slack_user_id_pk" PRIMARY KEY("team_id","slack_user_id")
);
