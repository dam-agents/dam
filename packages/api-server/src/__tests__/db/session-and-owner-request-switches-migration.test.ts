import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, runMigrations } from "db";
import {
  freshDatabase,
  migrationsUpTo,
  type FreshDatabase,
} from "./fresh-database.js";

// TEST_OVERVIEW: the release that moves the session and owner-request tools to the dam CLI, on a real database. A database is built up to the migration before it, given keys and grants of the platform's Connection as the release before left them, and keys a person made, and then migrated once more. Every platform grant gains the two new switches on the Agent itself; every key the platform issued gains their permissions there, and on its sub-agents where it holds `sessions:manage`; every other key gains both on each side that holds `sessions:manage`, and nothing else changes.

const LAST_BEFORE = 22;

let database: FreshDatabase;
let client: ReturnType<typeof createDb>["sql"];

const migrate = (folder: string): Promise<void> => {
  const quiet = new URL(database.url);
  quiet.searchParams.set("client_min_messages", "warning");
  return runMigrations(quiet.toString(), folder);
};

/* TEST_SCENARIO: key-all is a platform key with every switch of the release before; key-narrow is one whose owner switched off schedules on itself and sessions on its sub-agents; key-user is a person's key that talks to Agents; key-reader is a person's key that only reads; key-agent is a key a person made for an Agent, talking to its sub-agents; key-twice already names one of the two. Grants: grant-all and grant-narrow are platform grants with their lists of switches; grant-old is a platform grant written before switches; grant-other is another Connection's grant. */
const SEED = `
INSERT INTO api_keys (id, owner_sub, name, hash, scopes, agent_id, sub_agent_scopes, holds_roles) VALUES
  ('key-all',    'ada', 'all',    'h-all',    ARRAY['agents:manage', 'schedules:manage', 'artifacts:manage'], 'agent-1', ARRAY['sessions:manage', 'files:manage'], true),
  ('key-narrow', 'ada', 'narrow', 'h-narrow', ARRAY['artifacts:manage'], 'agent-2', ARRAY['files:manage'], true),
  ('key-user',   'ada', 'user',   'h-user',   ARRAY['agents:read', 'sessions:manage'], NULL, NULL, false),
  ('key-reader', 'ada', 'reader', 'h-reader', ARRAY['sessions:read'], NULL, NULL, false),
  ('key-agent',  'ada', 'agent',  'h-agent',  ARRAY['schedules:manage'], 'agent-3', ARRAY['sessions:manage'], false),
  ('key-twice',  'ada', 'twice',  'h-twice',  ARRAY['sessions:manage', 'ownerRequests:manage'], NULL, NULL, false);
INSERT INTO connections (id, owner, template_id, name, inputs, auth, contributions) VALUES
  ('conn-dam',   'ada', 'dam',           'dam',   '{}', '{"kind":"header"}', '[]'),
  ('conn-other', 'ada', 'custom-header', 'other', '{}', '{"kind":"header"}', '[]');
INSERT INTO connection_grants (connection_id, agent_id, scope, derived_key) VALUES
  ('conn-dam',   'agent-1', '{"kind":"platform","reach":"own","switches":["schedules","sub-agent-sessions"]}', 'key-all'),
  ('conn-dam',   'agent-2', '{"kind":"platform","reach":"own","switches":[]}', 'key-narrow'),
  ('conn-dam',   'agent-4', '{"kind":"platform","reach":"own"}', NULL),
  ('conn-other', 'agent-1', '{"kind":"github","reach":"all"}', NULL);
`;

const rows = async (query: string): Promise<string[]> =>
  (await client.unsafe<{ line: string }[]>(query)).map((r) => r.line);

beforeAll(async () => {
  database = await freshDatabase({ migrated: false });
  client = createDb(database.url, { poolMax: 2 }).sql;
  const upToBefore = migrationsUpTo(LAST_BEFORE, "owner-request-switches");
  const upToThis = migrationsUpTo(LAST_BEFORE + 1, "owner-request-switches");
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

describe("the release that moves the session and owner-request tools to the CLI", () => {
  // TEST_SCENARIO: a platform key gains both permissions on itself whatever its owner switched off, and on its sub-agents only while it holds sessions:manage there; a person's key gains both on each side holding sessions:manage and no other key changes; a permission already named is not named twice.
  it("gives both permissions to the keys that could already have them used", async () => {
    expect(
      await rows(
        `SELECT id || ' ' || array_to_string(scopes, ',') || ' | ' || coalesce(array_to_string(sub_agent_scopes, ','), '-') AS line FROM api_keys ORDER BY id`,
      ),
    ).toEqual([
      "key-agent schedules:manage | sessions:manage,sessionMessages:manage,ownerRequests:manage",
      "key-all agents:manage,schedules:manage,artifacts:manage,sessionMessages:manage,ownerRequests:manage | sessions:manage,files:manage,sessionMessages:manage,ownerRequests:manage",
      "key-narrow artifacts:manage,sessionMessages:manage,ownerRequests:manage | files:manage",
      "key-reader sessions:read | -",
      "key-twice sessions:manage,ownerRequests:manage,sessionMessages:manage | -",
      "key-user agents:read,sessions:manage,sessionMessages:manage,ownerRequests:manage | -",
    ]);
  });

  // TEST_SCENARIO: every platform grant that lists its switches gains the two new ones after them; a grant written before switches, read as every switch, and another Connection's grant are left as they were.
  it("gives every platform grant the two new switches", async () => {
    expect(
      await rows(
        `SELECT agent_id || ' ' || connection_id || ' ' || scope::text AS line FROM connection_grants ORDER BY agent_id, connection_id`,
      ),
    ).toEqual([
      'agent-1 conn-dam {"kind": "platform", "reach": "own", "switches": ["schedules", "sub-agent-sessions", "session-messages", "owner-requests"]}',
      'agent-1 conn-other {"kind": "github", "reach": "all"}',
      'agent-2 conn-dam {"kind": "platform", "reach": "own", "switches": ["session-messages", "owner-requests"]}',
      'agent-4 conn-dam {"kind": "platform", "reach": "own"}',
    ]);
  });
});
