ALTER TABLE "connection_grants" DROP COLUMN "tool_access";--> statement-breakpoint
-- The tool mode is a tool rule since 0025; the Connection's tool_access keeps only the tools last read from its server.
UPDATE "connections" SET "tool_access" = NULLIF("tool_access" - 'mode', '{}'::jsonb) WHERE "tool_access" ? 'mode';
