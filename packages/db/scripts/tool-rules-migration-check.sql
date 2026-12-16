-- Checks migrations 0025, 0026 and 0027 on every combination of a grant's tool access and its
-- Connection's tool mode: after the copy, every tool of every grant gets the
-- rule it got before, so no Agent gains or loses a tool. Run on an empty
-- database by `mise run //packages/db:test:tool-rules-migration`.
\set ON_ERROR_STOP on
BEGIN;

CREATE TABLE connections (
  id text PRIMARY KEY,
  owner text NOT NULL,
  template_id text NOT NULL,
  tool_access jsonb
);
CREATE TABLE connection_grants (
  connection_id text NOT NULL REFERENCES connections (id) ON DELETE CASCADE,
  agent_id text NOT NULL,
  tool_access jsonb,
  PRIMARY KEY (connection_id, agent_id)
);

-- One Connection per stored mode, plus one that stores none and one whose
-- tool_access the api-server cannot read; both of those follow the Template's
-- default. Each lists two read tools, r_named and r_free, and one other tool,
-- w_named. A tool it does not list, x_new, is not a read tool.
INSERT INTO connections (id, owner, template_id, tool_access)
SELECT m.id, 'owner-' || m.id, 'custom-mcp',
  CASE
    WHEN m.mode IS NULL AND m.id = 'unreadable' THEN
      '{"mode":"read-only","tools":"broken","listedAt":null,"listError":null}'::jsonb
    WHEN m.mode IS NULL THEN NULL
    ELSE jsonb_build_object(
      'mode', m.mode,
      'tools', '[{"name":"r_named","readOnly":true},{"name":"r_free","readOnly":true},{"name":"w_named","readOnly":false}]'::jsonb,
      'listedAt', '2026-12-01T00:00:00.000Z',
      'listError', NULL)
  END
FROM (VALUES
  ('allow-all', 'allow-all'),
  ('read-only', 'read-only'),
  ('needs-approval', 'needs-approval'),
  ('none', NULL),
  ('unreadable', NULL)
) AS m(id, mode);

CREATE TEMP TABLE access_shapes (agent_id text PRIMARY KEY, access jsonb);

-- Every read rule, every write rule, and for r_named and w_named no override or
-- each rule: 144 accesses. Then no access, a JSON null, and the shapes the
-- api-server could not read, which blocked every tool.
INSERT INTO access_shapes
SELECT format('a-%s-%s-%s-%s', r, w, coalesce(ro, 'none'), coalesce(wo, 'none')),
  jsonb_build_object('read', r, 'write', w, 'overrides',
    jsonb_strip_nulls(jsonb_build_object('r_named', ro, 'w_named', wo)))
FROM unnest(ARRAY['allow', 'ask', 'block']) AS r,
     unnest(ARRAY['allow', 'ask', 'block']) AS w,
     unnest(ARRAY['allow', 'ask', 'block', NULL]) AS ro,
     unnest(ARRAY['allow', 'ask', 'block', NULL]) AS wo;
INSERT INTO access_shapes VALUES
  ('no-access', NULL),
  ('json-null', 'null'::jsonb),
  ('extra-key', '{"read":"ask","write":"allow","overrides":{"w_named":"block"},"note":1}'),
  ('bad-string', '"garbage"'),
  ('bad-missing-write', '{"read":"allow","overrides":{}}'),
  ('bad-write', '{"read":"allow","write":"maybe","overrides":{}}'),
  ('bad-overrides-array', '{"read":"allow","write":"allow","overrides":[]}'),
  ('bad-override-rule', '{"read":"allow","write":"allow","overrides":{"w_named":"maybe"}}'),
  ('bad-override-number', '{"read":"allow","write":"allow","overrides":{"w_named":1}}');

INSERT INTO connection_grants (connection_id, agent_id, tool_access)
SELECT c.id, s.agent_id, s.access FROM connections c CROSS JOIN access_shapes s;

-- The rule a tool got before 0025, from the old columns, as the api-server read
-- them: the grant's access (an unreadable one blocking every tool), else the
-- access of the Connection's mode, else null for the Template's default.
CREATE TEMP TABLE probes (tool text PRIMARY KEY, is_read boolean);
INSERT INTO probes VALUES
  ('r_named', true), ('r_free', true), ('w_named', false), ('x_new', false);

CREATE TEMP TABLE before_rules AS
SELECT g.connection_id, g.agent_id, p.tool,
  CASE
    WHEN g.tool_access IS NOT NULL AND jsonb_typeof(g.tool_access) <> 'null' THEN
      CASE
        WHEN g.agent_id LIKE 'bad-%' THEN 'block'
        ELSE coalesce(
          g.tool_access -> 'overrides' ->> p.tool,
          CASE WHEN p.is_read THEN g.tool_access ->> 'read' ELSE g.tool_access ->> 'write' END)
      END
    WHEN c.id IN ('none', 'unreadable') THEN NULL
    WHEN p.is_read THEN 'allow'
    ELSE CASE c.tool_access ->> 'mode'
      WHEN 'allow-all' THEN 'allow'
      WHEN 'read-only' THEN 'block'
      ELSE 'ask' END
  END AS rule
FROM connection_grants g
JOIN connections c ON c.id = g.connection_id
CROSS JOIN probes p;

\ir ../drizzle/0025_tool_rules.sql

-- The rule a tool gets from the tool rules: the grant's rule for the tool, else
-- its group's; a grant with no rule takes the Connection's mode rules, and a
-- Connection with none its Template's default (null).
CREATE TEMP TABLE after_rules AS
SELECT g.connection_id, g.agent_id, p.tool,
  (SELECT CASE r.mode WHEN 'ask_always' THEN 'ask' ELSE r.mode::text END
   FROM tool_rules r
   WHERE r.connection_id = g.connection_id
     AND r.agent_id IS NOT DISTINCT FROM (
       CASE WHEN EXISTS (
         SELECT 1 FROM tool_rules o
         WHERE o.connection_id = g.connection_id AND o.agent_id = g.agent_id)
       THEN g.agent_id END)
     AND r.operation IS NULL
     AND (r.tool = p.tool
       OR (r.tool_group = CASE WHEN p.is_read THEN 'read' ELSE 'other' END::tool_rule_group
           AND NOT EXISTS (
             SELECT 1 FROM tool_rules t
             WHERE t.connection_id = r.connection_id
               AND t.agent_id IS NOT DISTINCT FROM r.agent_id
               AND t.tool = p.tool)))) AS rule
FROM connection_grants g
CROSS JOIN probes p;

DO $$
DECLARE
  changed text;
BEGIN
  ASSERT (SELECT count(*) = 5 * 153 * 4 FROM before_rules), 'not every grant and tool was probed';
  SELECT string_agg(format('%s/%s/%s: %s -> %s', b.connection_id, b.agent_id, b.tool, b.rule, a.rule), '; ')
    INTO changed
  FROM before_rules b
  JOIN after_rules a USING (connection_id, agent_id, tool)
  WHERE a.rule IS DISTINCT FROM b.rule;
  ASSERT changed IS NULL, 'a tool changed its rule: ' || changed;
  ASSERT (SELECT bool_and(origin = 'migrated') FROM tool_rules), 'a copied rule is not marked migrated';
  ASSERT (SELECT bool_and(r.updated_by = c.owner) FROM tool_rules r JOIN connections c ON c.id = r.connection_id),
    'a copied rule does not name its Connection''s owner';
  ASSERT NOT EXISTS (SELECT 1 FROM tool_rules WHERE mode = 'ask_once'), 'ask became ask once';
  ASSERT (SELECT count(*) = 6 FROM tool_rules WHERE agent_id IS NULL),
    'each of the three modes is not exactly two rules';
  ASSERT NOT EXISTS (SELECT 1 FROM tool_rules WHERE connection_id IN ('none', 'unreadable') AND agent_id IS NULL),
    'a Connection that stored no readable mode got mode rules';
  ASSERT NOT EXISTS (SELECT 1 FROM tool_rules WHERE agent_id IN ('no-access', 'json-null')),
    'a grant with no access got rules';
  ASSERT (SELECT count(*) = 5 * 2 FROM tool_rules WHERE agent_id = 'a-ask-block-none-none'),
    'a grant with no overrides is not exactly its two group rules';
  ASSERT (SELECT count(*) = 5 * 4 FROM tool_rules WHERE agent_id = 'a-ask-block-allow-block'),
    'a grant with two overrides is not its two group rules and two tool rules';
  ASSERT (SELECT count(*) = 5 * 2 FROM tool_rules WHERE agent_id = 'bad-override-rule' AND mode = 'block' AND tool IS NULL),
    'an unreadable access is not two blocking group rules';
END $$;

-- 0026 drops the grant's old tool access and the Connection's stored mode,
-- and keeps the tools the Connection last read from its server.
CREATE TEMP TABLE before_0026 AS SELECT id, tool_access FROM connections;
CREATE TEMP TABLE rules_before_0026 AS SELECT * FROM tool_rules;
\ir ../drizzle/0026_drop_old_tool_access.sql
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_name = 'connection_grants' AND column_name = 'tool_access'),
    'connection_grants still has tool_access';
  ASSERT NOT EXISTS (SELECT 1 FROM connections WHERE tool_access ? 'mode'), 'a Connection kept its mode';
  ASSERT NOT EXISTS (
      SELECT 1 FROM connections c JOIN before_0026 b USING (id)
      WHERE c.tool_access IS DISTINCT FROM NULLIF(b.tool_access - 'mode', '{}'::jsonb)),
    'a Connection lost more than its mode';
  ASSERT (SELECT tool_access -> 'tools' IS NOT NULL FROM connections WHERE id = 'read-only'),
    'a Connection lost its tool list';
  ASSERT NOT EXISTS (
      (SELECT * FROM tool_rules EXCEPT SELECT * FROM rules_before_0026)
      UNION ALL
      (SELECT * FROM rules_before_0026 EXCEPT SELECT * FROM tool_rules)),
    '0026 changed a tool rule';
END $$;

-- A rule goes with its grant, and with its Connection.
DELETE FROM connection_grants WHERE connection_id = 'read-only' AND agent_id = 'a-ask-block-allow-block';
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM tool_rules WHERE connection_id = 'read-only' AND agent_id = 'a-ask-block-allow-block'),
    'a revoked grant kept its rules';
END $$;
DELETE FROM connections WHERE id = 'needs-approval';
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM tool_rules WHERE connection_id = 'needs-approval'),
    'a deleted Connection kept its rules';
END $$;

-- 0027 adds remembered answers of ask once rules. An answer goes with its
-- rule: a rule deleted, or a grant revoked, drops it; a rule whose mode changes
-- in place drops it; any other change keeps it.
\ir ../drizzle/0027_tool_answers.sql
INSERT INTO connections (id, owner, template_id) VALUES ('asks-once', 'owner-asks-once', 'custom-mcp');
INSERT INTO connection_grants (connection_id, agent_id) VALUES ('asks-once', 'a-1'), ('asks-once', 'a-2');
INSERT INTO tool_rules (connection_id, agent_id, tool_group, tool, mode, origin, updated_by) VALUES
  ('asks-once', 'a-1', 'read', NULL, 'allow', 'user', 'owner'),
  ('asks-once', 'a-1', 'other', NULL, 'ask_once', 'user', 'owner'),
  ('asks-once', 'a-1', NULL, 'w_named', 'ask_once', 'user', 'owner'),
  ('asks-once', 'a-1', NULL, 'w_other', 'ask_once', 'user', 'owner'),
  ('asks-once', 'a-2', 'read', NULL, 'allow', 'user', 'owner'),
  ('asks-once', 'a-2', 'other', NULL, 'ask_once', 'user', 'owner');
INSERT INTO tool_answers (rule_id, verdict, answered_by)
SELECT id, 'allow', 'editor' FROM tool_rules WHERE connection_id = 'asks-once' AND mode = 'ask_once';
DO $$ BEGIN
  ASSERT (SELECT count(*) = 4 FROM tool_answers), 'an ask once rule took no answer';
  ASSERT (SELECT answered_at IS NOT NULL FROM tool_answers LIMIT 1), 'an answer has no time';
END $$;
UPDATE tool_rules SET reason = 'set by owner', updated_at = now()
WHERE connection_id = 'asks-once' AND agent_id = 'a-1' AND tool_group = 'other';
UPDATE tool_rules SET mode = 'ask_once'
WHERE connection_id = 'asks-once' AND agent_id = 'a-1' AND tool = 'w_other';
DO $$ BEGIN
  ASSERT (SELECT count(*) = 4 FROM tool_answers), 'a change other than the mode dropped an answer';
END $$;
UPDATE tool_rules SET mode = 'ask_always'
WHERE connection_id = 'asks-once' AND agent_id = 'a-1' AND tool_group = 'other';
DELETE FROM tool_rules WHERE connection_id = 'asks-once' AND agent_id = 'a-1' AND tool = 'w_named';
DO $$ BEGIN
  ASSERT NOT EXISTS (
      SELECT 1 FROM tool_answers a JOIN tool_rules r ON r.id = a.rule_id
      WHERE r.agent_id = 'a-1' AND (r.tool_group = 'other' OR r.tool = 'w_named')),
    'a rule whose mode changed, or a deleted rule, kept its answer';
  ASSERT (SELECT count(*) = 2 FROM tool_answers), 'an answer of another rule was dropped';
END $$;
DELETE FROM connection_grants WHERE connection_id = 'asks-once' AND agent_id = 'a-2';
DELETE FROM connections WHERE id = 'asks-once';
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM tool_answers), 'a revoked grant or a deleted Connection kept an answer';
END $$;

ROLLBACK;
\echo tool rules migration: every tool keeps its rule, and every answer goes with its rule
