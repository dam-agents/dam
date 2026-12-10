-- Invocations are removed: an Agent's only helpers are its sub-agents, and an
-- Environment is one of them.
--
-- A kept child that an Agent launched itself with the removed tools, and that
-- is still kept, becomes an ordinary sub-agent of that Agent: it is recorded
-- under its parent, and its record of what it took from its launcher goes, so
-- the Connections it holds are its own grants from now on. A child that used
-- its launcher's network rules had no rule of its own that counted: its own
-- rules go, and it gets a copy of its launcher's, the denies with the allows,
-- so it reaches exactly what it reached the moment before. A child with rules
-- of its own keeps them, except a rule the launcher worded for it: such a rule
-- was never held to what the launcher holds, and a sub-agent holds no rule its
-- parent did not give it. A copied rule stays when the launcher later loses
-- its own, as every rule a parent gives does. Every other child the tools
-- launched (one-off, one that launched an Agent of its own, or one a child
-- launched) keeps its launch record, by which the api-server deletes it,
-- machine and all, once it starts.
--
-- An Environment of an Agent that is no sub-agent becomes that Agent's
-- sub-agent in the same way, by the same three rules for its network: one
-- that used its Agent's rules gets a copy of them (the platform's own rule
-- excepted, which every Agent holds for itself), one that held rules its Agent
-- worded loses those, and one with a copy keeps it. An Environment of a
-- sub-agent gets no parent, since sub-agents are one level deep, so the
-- api-server deletes it, machine and all, as it does a one-off child. The
-- Connections an Environment holds are its own grants already. Requests that
-- wait for the owner about a rule an Agent worded for its child go, since
-- nothing words such a rule any more.
--
-- No sub-agent keeps a Slack Connection: the Slack Account, or any Connection
-- that sends a credential to, signs for, or names an MCP server on slack.com
-- or a host under it. A parent never grants one, since a Slack channel limit
-- holds only the Agent whose grant carries it; a child that took one from its
-- launcher was held to the launcher's channels by the launch record that goes
-- here, and a sub-agent's parent could grant one before this rule. The owner
-- grants it again where it is wanted. The rules each such grant brought go
-- with it.
--
-- Then everything only the tools used goes: their tables, the record of what
-- a child took from its launcher, the owner's switch that let Environments
-- have rules of their own, the two permission names in stored keys, and the
-- dismissed home feed questions. The columns of control.agents and
-- control.agent_signals the tools used stay, unread and unwritten, because an
-- older controller still reads them.
CREATE TEMPORARY TABLE kept_children ON COMMIT DROP AS
SELECT i.id AS agent_id, i.driver_agent_id AS parent_agent_id, ai.egress_from
FROM invocations i
JOIN agent_inheritance ai
  ON ai.agent_id = i.id AND ai.parent_agent_id = i.driver_agent_id
WHERE i.keep_until IS NOT NULL
  AND i.keep_until > now()
  AND i.reaped_at IS NULL
  AND i.root_driver_id = i.driver_agent_id
  AND NOT EXISTS (SELECT 1 FROM agent_inheritance d WHERE d.agent_id = i.driver_agent_id)
  AND NOT EXISTS (SELECT 1 FROM agent_inheritance c WHERE c.parent_agent_id = i.id)
  AND NOT EXISTS (SELECT 1 FROM agent_parents p WHERE p.agent_id = i.driver_agent_id)
  AND NOT EXISTS (
    SELECT 1 FROM agent_parents p
    WHERE p.agent_id = i.id OR p.parent_agent_id = i.id
  );
--> statement-breakpoint
INSERT INTO agent_parents (agent_id, parent_agent_id)
SELECT agent_id, parent_agent_id FROM kept_children;
--> statement-breakpoint
DELETE FROM egress_rules r
USING kept_children k
WHERE r.agent_id = k.agent_id
  AND (r.source = 'driver' OR k.egress_from = 'parent');
--> statement-breakpoint
INSERT INTO egress_rules
  (id, agent_id, host, port, method, path_pattern, verdict, decided_by, status, source)
SELECT gen_random_uuid()::text, k.agent_id, r.host, r.port, r.method,
       r.path_pattern, r.verdict, k.parent_agent_id, 'active', 'inherited'
FROM kept_children k
JOIN egress_rules r ON r.agent_id = k.parent_agent_id
WHERE k.egress_from = 'parent'
  AND r.status = 'active'
  AND r.source <> 'platform:environments';
--> statement-breakpoint
CREATE TEMPORARY TABLE kept_environments ON COMMIT DROP AS
SELECT e.id AS agent_id, e.environment_of AS parent_agent_id,
       COALESCE(ai.egress_from, 'parent') AS egress_from
FROM control.agents e
JOIN control.agents o
  ON o.id = e.environment_of AND o.owner_sub = e.owner_sub
LEFT JOIN agent_inheritance ai ON ai.agent_id = e.id
WHERE o.link_from IS NULL
  AND o.environment_of IS NULL
  AND NOT EXISTS (SELECT 1 FROM agent_parents p WHERE p.agent_id = o.id)
  AND NOT EXISTS (
    SELECT 1 FROM agent_parents p
    WHERE p.agent_id = e.id OR p.parent_agent_id = e.id
  );
--> statement-breakpoint
INSERT INTO agent_parents (agent_id, parent_agent_id)
SELECT agent_id, parent_agent_id FROM kept_environments;
--> statement-breakpoint
DELETE FROM egress_rules r
USING kept_environments k
WHERE r.agent_id = k.agent_id
  AND (r.source = 'driver'
       OR (k.egress_from = 'parent' AND r.source <> 'platform:environments'));
--> statement-breakpoint
INSERT INTO egress_rules
  (id, agent_id, host, port, method, path_pattern, verdict, decided_by, status, source)
SELECT gen_random_uuid()::text, k.agent_id, r.host, r.port, r.method,
       r.path_pattern, r.verdict, k.parent_agent_id, 'active', 'inherited'
FROM kept_environments k
JOIN egress_rules r ON r.agent_id = k.parent_agent_id
WHERE k.egress_from = 'parent'
  AND r.status = 'active'
  AND r.source <> 'platform:environments'
  AND NOT EXISTS (
    SELECT 1 FROM egress_rules own
    WHERE own.agent_id = k.agent_id
      AND own.status = 'active'
      AND own.host = r.host
      AND coalesce(own.port, 0) = coalesce(r.port, 0)
      AND own.method = r.method
      AND own.path_pattern = r.path_pattern
  );
--> statement-breakpoint
DELETE FROM pending_approvals
WHERE status = 'pending'
  AND type = 'egress_proposal'
  AND (payload ? 'forAgentId' OR payload ? 'widerThanDriver');
--> statement-breakpoint
CREATE TEMPORARY TABLE sub_agent_slack_grants ON COMMIT DROP AS
SELECT g.agent_id, g.connection_id
FROM connection_grants g
JOIN agent_parents p ON p.agent_id = g.agent_id
JOIN connections c ON c.id = g.connection_id
WHERE c.template_id = 'slack'
  OR EXISTS (
    SELECT 1
    FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(c.contributions) = 'array'
        THEN c.contributions ELSE '[]'::jsonb END
    ) x
    WHERE (
        x->>'kind' IN ('egress-inject', 'egress-sign')
        AND lower(split_part(x->>'host', ':', 1)) ~ '(^|\.)slack\.com$'
      )
      OR (
        x->>'kind' = 'mcp-entry'
        AND lower(substring(x->>'url' FROM '^[A-Za-z][A-Za-z0-9+.-]*://(?:[^/@?#]*@)?([^/:?#]+)'))
          ~ '(^|\.)slack\.com$'
      )
  );
--> statement-breakpoint
DELETE FROM egress_rules r
USING sub_agent_slack_grants s
WHERE r.agent_id = s.agent_id AND r.source = 'connection:' || s.connection_id;
--> statement-breakpoint
DELETE FROM connection_grants g
USING sub_agent_slack_grants s
WHERE g.agent_id = s.agent_id AND g.connection_id = s.connection_id;
--> statement-breakpoint
UPDATE api_keys
SET scopes = array_remove(array_remove(scopes, 'invocations:read'), 'invocations:manage')
WHERE scopes && ARRAY['invocations:read', 'invocations:manage']::text[];
--> statement-breakpoint
UPDATE api_keys
SET sub_agent_scopes = array_remove(array_remove(sub_agent_scopes, 'invocations:read'), 'invocations:manage')
WHERE sub_agent_scopes && ARRAY['invocations:read', 'invocations:manage']::text[];
--> statement-breakpoint
DELETE FROM attention_state WHERE item_kind = 'owner-question';
--> statement-breakpoint
DROP TABLE "agent_child_egress_grants" CASCADE;--> statement-breakpoint
DROP TABLE "agent_inheritance" CASCADE;--> statement-breakpoint
DROP TABLE "invocation_runs" CASCADE;--> statement-breakpoint
DROP TABLE "invocations" CASCADE;