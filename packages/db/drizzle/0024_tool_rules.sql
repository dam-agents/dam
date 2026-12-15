-- Tool access moves into a table of its own, one tool rule per row, so a later
-- change can decide it from the rows as data and add rules per operation and
-- rules from an Agent's description. A row names the read tools, every other
-- tool, or one tool. A row with an Agent belongs to its grant; a row with no
-- Agent is the Connection's tool mode, which a grant with no rule of its own
-- follows. The copy below is one to one, so no Agent gains or loses a tool:
-- each mode becomes two rows (read tools allowed; every other tool allowed,
-- blocked or asked); each grant's access becomes its two group rows and one row
-- per tool it names; ask becomes ask_always; a grant access the api-server could
-- not read blocked every tool, and is copied as two blocking rows. A Connection
-- with no mode stored, or with a tool_access the api-server could not read, gets
-- no rows and keeps its Template's default, as it did. The old
-- values stay where they were, unread and no longer written, so an api-server
-- of the previous release still reads them while the new one rolls out.
CREATE TYPE "public"."tool_rule_group" AS ENUM('read', 'other');--> statement-breakpoint
CREATE TYPE "public"."tool_rule_mode" AS ENUM('allow', 'ask_always', 'ask_once', 'block');--> statement-breakpoint
CREATE TYPE "public"."tool_rule_origin" AS ENUM('description', 'user', 'migrated');--> statement-breakpoint
CREATE TABLE "tool_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connection_id" text NOT NULL,
	"agent_id" text,
	"tool_group" "tool_rule_group",
	"tool" text,
	"operation" text,
	"mode" "tool_rule_mode" NOT NULL,
	"origin" "tool_rule_origin" NOT NULL,
	"reason" text,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tool_rules_scope_key" UNIQUE NULLS NOT DISTINCT("connection_id","agent_id","tool_group","tool","operation"),
	CONSTRAINT "tool_rules_group_or_tool" CHECK (("tool_rules"."tool_group" IS NULL) <> ("tool_rules"."tool" IS NULL)),
	CONSTRAINT "tool_rules_operation_of_tool" CHECK ("tool_rules"."operation" IS NULL OR "tool_rules"."tool" IS NOT NULL),
	CONSTRAINT "tool_rules_connection_mode" CHECK ("tool_rules"."agent_id" IS NOT NULL OR ("tool_rules"."tool_group" IS NOT NULL AND ("tool_rules"."tool_group" <> 'read' OR "tool_rules"."mode" = 'allow')))
);
--> statement-breakpoint
ALTER TABLE "tool_rules" ADD CONSTRAINT "tool_rules_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_rules" ADD CONSTRAINT "tool_rules_grant_fk" FOREIGN KEY ("connection_id","agent_id") REFERENCES "public"."connection_grants"("connection_id","agent_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tool_rules_agent_idx" ON "tool_rules" USING btree ("agent_id");
--> statement-breakpoint
INSERT INTO tool_rules (connection_id, agent_id, tool_group, mode, origin, updated_by)
SELECT c.id, NULL, g.tool_group::tool_rule_group, g.mode::tool_rule_mode, 'migrated', c.owner
FROM connections c
CROSS JOIN LATERAL (VALUES
  ('read', 'allow'),
  ('other', CASE c.tool_access ->> 'mode'
              WHEN 'allow-all' THEN 'allow'
              WHEN 'read-only' THEN 'block'
              ELSE 'ask_always' END)
) AS g(tool_group, mode)
WHERE jsonb_typeof(c.tool_access) = 'object'
  AND c.tool_access ->> 'mode' IN ('allow-all', 'read-only', 'needs-approval')
  AND jsonb_typeof(c.tool_access -> 'listedAt') IN ('string', 'null')
  AND jsonb_typeof(c.tool_access -> 'listError') IN ('string', 'null')
  AND CASE jsonb_typeof(c.tool_access -> 'tools')
    WHEN 'null' THEN true
    WHEN 'array' THEN NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(c.tool_access -> 'tools') AS t(tool)
      WHERE jsonb_typeof(t.tool) <> 'object'
        OR jsonb_typeof(t.tool -> 'name') IS DISTINCT FROM 'string'
        OR jsonb_typeof(t.tool -> 'readOnly') IS DISTINCT FROM 'boolean'
    )
    ELSE false END;
--> statement-breakpoint
WITH grant_access AS (
  SELECT cg.connection_id, cg.agent_id, c.owner, cg.tool_access AS access,
    CASE WHEN jsonb_typeof(cg.tool_access) = 'object'
          AND jsonb_typeof(cg.tool_access -> 'overrides') = 'object'
      THEN cg.tool_access ->> 'read' IN ('allow', 'ask', 'block')
        AND cg.tool_access ->> 'write' IN ('allow', 'ask', 'block')
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_each(cg.tool_access -> 'overrides') AS o(tool, rule)
          WHERE CASE WHEN jsonb_typeof(o.rule) = 'string'
            THEN o.rule #>> '{}' NOT IN ('allow', 'ask', 'block')
            ELSE true END
        )
      ELSE false END AS readable
  FROM connection_grants cg
  JOIN connections c ON c.id = cg.connection_id
  WHERE cg.tool_access IS NOT NULL AND jsonb_typeof(cg.tool_access) <> 'null'
)
INSERT INTO tool_rules (connection_id, agent_id, tool_group, mode, origin, updated_by)
SELECT a.connection_id, a.agent_id, g.tool_group::tool_rule_group,
  (CASE g.rule WHEN 'ask' THEN 'ask_always' ELSE g.rule END)::tool_rule_mode,
  'migrated', a.owner
FROM grant_access a
CROSS JOIN LATERAL (VALUES
  ('read', CASE WHEN a.readable THEN a.access ->> 'read' ELSE 'block' END),
  ('other', CASE WHEN a.readable THEN a.access ->> 'write' ELSE 'block' END)
) AS g(tool_group, rule);
--> statement-breakpoint
WITH grant_access AS (
  SELECT cg.connection_id, cg.agent_id, c.owner, cg.tool_access AS access,
    CASE WHEN jsonb_typeof(cg.tool_access) = 'object'
          AND jsonb_typeof(cg.tool_access -> 'overrides') = 'object'
      THEN cg.tool_access ->> 'read' IN ('allow', 'ask', 'block')
        AND cg.tool_access ->> 'write' IN ('allow', 'ask', 'block')
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_each(cg.tool_access -> 'overrides') AS o(tool, rule)
          WHERE CASE WHEN jsonb_typeof(o.rule) = 'string'
            THEN o.rule #>> '{}' NOT IN ('allow', 'ask', 'block')
            ELSE true END
        )
      ELSE false END AS readable
  FROM connection_grants cg
  JOIN connections c ON c.id = cg.connection_id
  WHERE cg.tool_access IS NOT NULL AND jsonb_typeof(cg.tool_access) <> 'null'
)
INSERT INTO tool_rules (connection_id, agent_id, tool, mode, origin, updated_by)
SELECT a.connection_id, a.agent_id, o.tool,
  (CASE o.rule #>> '{}' WHEN 'ask' THEN 'ask_always' ELSE o.rule #>> '{}' END)::tool_rule_mode,
  'migrated', a.owner
FROM grant_access a
CROSS JOIN LATERAL jsonb_each(
  CASE WHEN a.readable THEN a.access -> 'overrides' ELSE '{}'::jsonb END
) AS o(tool, rule);
