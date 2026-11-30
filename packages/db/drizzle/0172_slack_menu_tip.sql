-- The /platform hint leaves the Agent Footer and becomes a private tip for new
-- Slack users, so each person's record also keeps when they last got the tip
-- and when they first ran the slash command, which ends the tip.
ALTER TABLE "slack_untagged_reply_notes" ADD COLUMN "menu_tip_noted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "slack_untagged_reply_notes" ADD COLUMN "command_used_at" timestamp with time zone;