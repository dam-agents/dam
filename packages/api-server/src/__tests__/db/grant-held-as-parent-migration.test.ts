import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, runMigrations } from "db";
import {
  freshDatabase,
  migrationsUpTo,
  type FreshDatabase,
} from "./fresh-database.js";

// TEST_OVERVIEW: the release after which a sub-agent holds a Connection as its parent holds it, on a real database. A database is built up to the migration before it and given a parent, its sub-agent and an Agent with no parent, with the grants a sub-agent could hold until then: a copy equal to its parent's, copies that differ from it in one term each, a Connection its parent does not hold, and the platform's own Connection. After the migration the equal copy follows the parent's grant and stores nothing, every copy that differs is gone, so no sub-agent holds more than before, and every other grant is as it was. The controller's view names the parent's derived credential for the sub-agent.

const LAST_BEFORE = 29;

let database: FreshDatabase;
let client: ReturnType<typeof createDb>["sql"];

const migrate = (folder: string): Promise<void> => {
  const quiet = new URL(database.url);
  quiet.searchParams.set("client_min_messages", "warning");
  return runMigrations(quiet.toString(), folder);
};

/* TEST_SCENARIO: builder holds conn-gh with the scope of repository 7, the key for it and a tool access, and its sub-agent tester holds an equal copy. Of the copies that differ in one term, tester holds conn-repo with one repository where builder holds the whole Connection, conn-key with a scoped credential where builder's grant names none and so sends the Connection's own, conn-tools with a stricter tool access, and conn-slack with one channel where builder reads two. tester also holds conn-mcp, which builder does not hold, and the platform's Connection with a key of its own. solo, an Agent with no parent, holds conn-mcp with a tool access. */
const SEED = `
INSERT INTO connections (id, owner, template_id, name, inputs, auth, contributions) VALUES
  ('conn-gh',    'ada', 'github',     'gh',    '{}', '{"kind":"header"}', '[]'),
  ('conn-repo',  'ada', 'github',     'repo',  '{}', '{"kind":"header"}', '[]'),
  ('conn-key',   'ada', 'github',     'key',   '{}', '{"kind":"header"}', '[]'),
  ('conn-tools', 'ada', 'custom-mcp', 'tools', '{}', '{"kind":"header"}', '[]'),
  ('conn-slack', 'ada', 'slack',      'slack', '{}', '{"kind":"header"}', '[]'),
  ('conn-mcp',   'ada', 'custom-mcp', 'mcp',   '{}', '{"kind":"header"}', '[]'),
  ('conn-dam',   'ada', 'dam',        'dam',   '{}', '{"kind":"header"}', '[]');
INSERT INTO agent_parents (agent_id, parent_agent_id) VALUES ('tester', 'builder');
INSERT INTO connection_grants (connection_id, agent_id, scope, derived_key, tool_access, channel_limit) VALUES
  ('conn-gh',    'builder', '{"repo":7}', 'key-7', '{"write":"ask","read":"allow"}', NULL),
  ('conn-gh',    'tester',  '{"repo":7}', 'key-7', '{"read":"allow","write":"ask"}', NULL),
  ('conn-repo',  'builder', NULL,         NULL,    NULL,                NULL),
  ('conn-repo',  'tester',  '{"repo":8}', NULL,    NULL,                NULL),
  ('conn-key',   'builder', '{"repo":9}', NULL,    NULL,                NULL),
  ('conn-key',   'tester',  '{"repo":9}', 'key-9', NULL,                NULL),
  ('conn-tools', 'builder', NULL,         NULL,    '{"write":"allow"}', NULL),
  ('conn-tools', 'tester',  NULL,         NULL,    '{"write":"ask"}',   NULL),
  ('conn-slack', 'builder', NULL,         NULL,    NULL,                '["C0000000001","C0000000002"]'),
  ('conn-slack', 'tester',  NULL,         NULL,    NULL,                '["C0000000001"]'),
  ('conn-mcp',   'tester',  NULL,         NULL,    '{"write":"allow"}', NULL),
  ('conn-dam',   'tester',  '{"kind":"platform","reach":"own"}', 'key-tester', NULL, NULL),
  ('conn-mcp',   'solo',    NULL,         NULL,    '{"write":"ask"}',   NULL);
`;

const rows = async (query: string): Promise<string[]> =>
  (await client.unsafe<{ line: string }[]>(query)).map((r) => r.line);

beforeAll(async () => {
  database = await freshDatabase({ migrated: false });
  client = createDb(database.url, { poolMax: 2 }).sql;
  const upToBefore = migrationsUpTo(LAST_BEFORE, "grant-held-as-parent");
  const upToThis = migrationsUpTo(LAST_BEFORE + 1, "grant-held-as-parent");
  try {
    await migrate(upToBefore);
    await client.unsafe(SEED);
    await migrate(upToThis);
  } finally {
    rmSync(upToBefore, { recursive: true, force: true });
    rmSync(upToThis, { recursive: true, force: true });
  }
});

afterAll(async () => {
  await client?.end({ timeout: 5 });
  await database?.drop();
});

describe("the release after which a sub-agent holds a Connection as its parent does", () => {
  // TEST_SCENARIO: every grant after the migration, with the parent it names and what it stores.
  it("makes an equal copy follow the parent's grant and removes every other one", async () => {
    expect(
      await rows(
        `SELECT agent_id || ' ' || connection_id || ' ' || coalesce(parent_agent_id, '-') || ' ' || coalesce(scope::text, '-') || ' ' || coalesce(derived_key, '-') || ' ' || coalesce(tool_access::text, '-') || ' ' || coalesce(channel_limit::text, '-') AS line
         FROM connection_grants ORDER BY agent_id, connection_id`,
      ),
    ).toEqual([
      'builder conn-gh - {"repo": 7} key-7 {"read": "allow", "write": "ask"} -',
      'builder conn-key - {"repo": 9} - - -',
      "builder conn-repo - - - - -",
      'builder conn-slack - - - - ["C0000000001", "C0000000002"]',
      'builder conn-tools - - - {"write": "allow"} -',
      'solo conn-mcp - - - {"write": "ask"} -',
      'tester conn-dam - {"kind": "platform", "reach": "own"} key-tester - -',
      "tester conn-gh builder - - - -",
    ]);
  });

  // TEST_SCENARIO: the derived credential the controller reads for each grant.
  it("names the parent's derived credential for the sub-agent's gateway", async () => {
    expect(
      await rows(
        `SELECT agent_id || ' ' || connection_id || ' ' || coalesce(derived_key, '-') AS line
         FROM control.agent_connection_grants ORDER BY agent_id, connection_id`,
      ),
    ).toEqual([
      "builder conn-gh key-7",
      "builder conn-key -",
      "builder conn-repo -",
      "builder conn-slack -",
      "builder conn-tools -",
      "solo conn-mcp -",
      "tester conn-dam key-tester",
      "tester conn-gh key-7",
    ]);
  });
});
