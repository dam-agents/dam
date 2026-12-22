import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, runMigrations } from "db";
import {
  freshDatabase,
  migrationsUpTo,
  type FreshDatabase,
} from "./fresh-database.js";

// TEST_OVERVIEW: the release after which a sub-agent holds a Connection as its parent holds it, on a real database. A database is built up to the migration before it and given a parent, its sub-agent and an Agent with no parent, with the grants a sub-agent could hold until then: a copy that differs from its parent's, a Connection its parent does not hold, and the platform's own Connection. After the migration the copy follows the parent's grant and stores nothing, the grant its parent lacks is gone, and every other grant is as it was. The controller's view names the parent's derived credential for the sub-agent.

const LAST_BEFORE = 29;

let database: FreshDatabase;
let client: ReturnType<typeof createDb>["sql"];

const migrate = (folder: string): Promise<void> => {
  const quiet = new URL(database.url);
  quiet.searchParams.set("client_min_messages", "warning");
  return runMigrations(quiet.toString(), folder);
};

/* TEST_SCENARIO: builder holds conn-gh with the scope of repository 7, the key for it and a tool access. Its sub-agent tester holds conn-gh with a copy that differs in all three, and a Slack channel limit of its own; it holds conn-mcp, which builder does not hold; and it holds the platform's Connection with a key of its own. solo, an Agent with no parent, holds conn-mcp with a tool access. */
const SEED = `
INSERT INTO connections (id, owner, template_id, name, inputs, auth, contributions) VALUES
  ('conn-gh',  'ada', 'github',      'gh',  '{}', '{"kind":"header"}', '[]'),
  ('conn-mcp', 'ada', 'custom-mcp',  'mcp', '{}', '{"kind":"header"}', '[]'),
  ('conn-dam', 'ada', 'dam',         'dam', '{}', '{"kind":"header"}', '[]');
INSERT INTO agent_parents (agent_id, parent_agent_id) VALUES ('tester', 'builder');
INSERT INTO connection_grants (connection_id, agent_id, scope, derived_key, tool_access, channel_limit) VALUES
  ('conn-gh',  'builder', '{"repo":7}', 'key-7',      '{"write":"ask"}',   NULL),
  ('conn-gh',  'tester',  '{"repo":8}', 'key-8',      '{"write":"allow"}', '["C0000000001"]'),
  ('conn-mcp', 'tester',  NULL,         NULL,         '{"write":"allow"}', NULL),
  ('conn-dam', 'tester',  '{"kind":"platform","reach":"own"}', 'key-tester', NULL, NULL),
  ('conn-mcp', 'solo',    NULL,         NULL,         '{"write":"ask"}',   NULL);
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
  it("makes a sub-agent's copy follow its parent's grant and removes what the parent lacks", async () => {
    expect(
      await rows(
        `SELECT agent_id || ' ' || connection_id || ' ' || coalesce(parent_agent_id, '-') || ' ' || coalesce(scope::text, '-') || ' ' || coalesce(derived_key, '-') || ' ' || coalesce(tool_access::text, '-') || ' ' || coalesce(channel_limit::text, '-') AS line
         FROM connection_grants ORDER BY agent_id, connection_id`,
      ),
    ).toEqual([
      'builder conn-gh - {"repo": 7} key-7 {"write": "ask"} -',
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
      "solo conn-mcp -",
      "tester conn-dam key-tester",
      "tester conn-gh key-7",
    ]);
  });
});
