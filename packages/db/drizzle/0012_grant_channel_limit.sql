-- A grant of a Connection can carry the Slack channel ids its Agent may read
-- through it, when the Connection's owner limited the grant to some channels.
-- A separate column and not part of tool_access, because a tool mode or a tool
-- access written afterwards replaces that whole value, and neither may lift
-- the limit. No backfill: a grant without a limit reads whatever its tool
-- access allows, as before.
ALTER TABLE "connection_grants" ADD COLUMN "channel_limit" jsonb;