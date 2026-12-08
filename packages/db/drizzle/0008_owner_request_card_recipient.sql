-- The Slack user whose DM holds a card's current post, recorded only when the
-- DM Bridge's email pairing delivered the card, because such a link can stop
-- answering where it stands: the operator may stop trusting its workspace, the
-- owner may turn cards off, or the link may be unlinked. Before every later
-- write, the card compares this user with the link that may answer now, and
-- redacts the post instead of sending new request details to a DM nobody may
-- answer in. A card a sign-in link delivered keeps it null, which is the path
-- every post before this column took.
ALTER TABLE "owner_request_cards" ADD COLUMN "recipient_user_id" text;--> statement-breakpoint
