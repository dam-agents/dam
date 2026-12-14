import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, runMigrations } from "db";
import {
  freshDatabase,
  migrationsUpTo,
  type FreshDatabase,
} from "./fresh-database.js";

// TEST_OVERVIEW: the release that takes the switches for making sub-agents and Apps off the grants of the platform's Connection whose Agent does not use them, on a real database. A database is built up to the migration before it, which gave every grant and key that existed then every switch, and given four Agents: one with no sub-agent and no App, one with a sub-agent only, one with an App only, and one with both. Then it is migrated once more. Each grant keeps a switch only where its Agent has what the switch makes, each key holds exactly the permissions of its grant's switches, and every other grant and key is as it was.

const LAST_BEFORE = 21;

let database: FreshDatabase;
let client: ReturnType<typeof createDb>["sql"];

const migrate = (folder: string): Promise<void> => {
  const quiet = new URL(database.url);
  quiet.searchParams.set("client_min_messages", "warning");
  return runMigrations(quiet.toString(), folder);
};

/* TEST_SCENARIO: agent-none has no sub-agent and no App; agent-sub has the sub-agent sub-1; agent-app has the App app-1, which is a sub-agent record too; agent-both has the sub-agent sub-2 and the App app-2. Each of the four, and sub-1, holds the platform's Connection as itself with the key the platform issued it, which the migration before gave every switch. agent-gh holds a GitHub grant, and key-user is a person's key holding agents:manage and apps:manage; neither is the platform's. */
const SEED = `
INSERT INTO connections (id, owner, template_id, name, inputs, auth, contributions) VALUES
  ('conn-dam', 'ada', 'platform', 'dam', '{}', '{"kind":"header"}', '[]'),
  ('conn-gh',  'ada', 'github',   'gh',  '{}', '{"kind":"header"}', '[]');
INSERT INTO agent_parents (agent_id, parent_agent_id) VALUES
  ('sub-1', 'agent-sub'),
  ('app-1', 'agent-app'),
  ('sub-2', 'agent-both'),
  ('app-2', 'agent-both');
INSERT INTO environments (agent_id, owning_agent_id, owner, name, host, endpoints) VALUES
  ('app-1', 'agent-app',  'ada', 'one', 'one.example', '[]'),
  ('app-2', 'agent-both', 'ada', 'two', 'two.example', '[]');
INSERT INTO connection_grants (connection_id, agent_id, scope) VALUES
  ('conn-dam', 'agent-none', '{"kind":"platform","reach":"own"}'),
  ('conn-dam', 'agent-sub',  '{"kind":"platform","reach":"own"}'),
  ('conn-dam', 'agent-app',  '{"kind":"platform","reach":"own"}'),
  ('conn-dam', 'agent-both', '{"kind":"platform","reach":"own"}'),
  ('conn-dam', 'sub-1',      '{"kind":"platform","reach":"own"}'),
  ('conn-gh',  'agent-gh',   '{"kind":"github-sign-in","scope":{"switches":["apps"]}}');
INSERT INTO api_keys (id, owner_sub, name, hash, scopes, agent_id, sub_agent_scopes, holds_roles) VALUES
  ('key-none', 'ada', 'none', 'h-none', ARRAY[]::text[], 'agent-none', ARRAY[]::text[], true),
  ('key-sub',  'ada', 'sub',  'h-sub',  ARRAY[]::text[], 'agent-sub',  ARRAY[]::text[], true),
  ('key-app',  'ada', 'app',  'h-app',  ARRAY[]::text[], 'agent-app',  ARRAY[]::text[], true),
  ('key-both', 'ada', 'both', 'h-both', ARRAY[]::text[], 'agent-both', ARRAY[]::text[], true),
  ('key-sub1', 'ada', 'sub1', 'h-sub1', ARRAY[]::text[], 'sub-1',      ARRAY[]::text[], true),
  ('key-user', 'ada', 'user', 'h-user', ARRAY['agents:manage', 'apps:manage'], NULL, NULL, false);
`;

const ITSELF =
  "agents:manage,schedules:manage,skills:manage,skillPublish:manage,artifacts:manage,apps:manage";
const SUB_AGENTS =
  "sessions:manage,files:manage,terminal:manage,lifecycle:manage,schedules:manage,connections:manage,egressRules:manage,spendLimits:manage";
const SUB_AGENT_SWITCHES =
  "sub-agent-sessions,sub-agent-files,sub-agent-terminal,sub-agent-lifecycle,sub-agent-schedules,sub-agent-connections,sub-agent-network-rules,sub-agent-spend-limits";

const rows = async (query: string): Promise<string[]> =>
  (await client.unsafe<{ line: string }[]>(query)).map((r) => r.line);

const grants = (): Promise<string[]> =>
  rows(
    `SELECT agent_id || ' ' || coalesce((SELECT string_agg(s, ',' ORDER BY n) FROM jsonb_array_elements_text(scope->'switches') WITH ORDINALITY AS l(s, n)), '-') AS line
     FROM connection_grants WHERE scope->>'kind' = 'platform' ORDER BY agent_id`,
  );

const keys = (): Promise<string[]> =>
  rows(
    `SELECT id || ' ' || array_to_string(scopes, ',') || ' | ' || coalesce(array_to_string(sub_agent_scopes, ','), '-') AS line FROM api_keys ORDER BY id`,
  );

let before: { grants: string[]; keys: string[] };

beforeAll(async () => {
  database = await freshDatabase({ migrated: false });
  client = createDb(database.url, { poolMax: 2 }).sql;
  const upToPrevious = migrationsUpTo(LAST_BEFORE - 1, "unused-switches");
  const upToBefore = migrationsUpTo(LAST_BEFORE, "unused-switches");
  const upToThis = migrationsUpTo(LAST_BEFORE + 1, "unused-switches");
  try {
    await migrate(upToPrevious);
    await client.unsafe(SEED);
    await migrate(upToBefore);
    before = { grants: await grants(), keys: await keys() };
    await migrate(upToThis);
  } finally {
    rmSync(upToPrevious, { recursive: true, force: true });
    rmSync(upToBefore, { recursive: true, force: true });
    rmSync(upToThis, { recursive: true, force: true });
  }
});

afterAll(async () => {
  await client?.end({ timeout: 5 });
  await database?.drop();
});

describe("the release that takes unused sub-agent and App switches off existing grants", () => {
  // TEST_SCENARIO: the migration before gave every grant and key the platform issued every switch, so the four kinds of Agent start alike.
  it("starts from grants and keys that hold every switch", () => {
    expect(before.grants).toEqual([
      `agent-app create-sub-agents,schedules,skills,artifacts,apps,${SUB_AGENT_SWITCHES}`,
      `agent-both create-sub-agents,schedules,skills,artifacts,apps,${SUB_AGENT_SWITCHES}`,
      `agent-none create-sub-agents,schedules,skills,artifacts,apps,${SUB_AGENT_SWITCHES}`,
      `agent-sub create-sub-agents,schedules,skills,artifacts,apps,${SUB_AGENT_SWITCHES}`,
      `sub-1 create-sub-agents,schedules,skills,artifacts,apps,${SUB_AGENT_SWITCHES}`,
    ]);
    expect(before.keys).toEqual([
      `key-app ${ITSELF} | ${SUB_AGENTS}`,
      `key-both ${ITSELF} | ${SUB_AGENTS}`,
      `key-none ${ITSELF} | ${SUB_AGENTS}`,
      `key-sub ${ITSELF} | ${SUB_AGENTS}`,
      `key-sub1 ${ITSELF} | ${SUB_AGENTS}`,
      "key-user agents:manage,apps:manage | -",
    ]);
  });

  // TEST_SCENARIO: an Agent with no sub-agent and no App loses both switches, one with a sub-agent keeps making sub-agents, one with an App keeps its Apps (an App is no sub-agent here), one with both keeps both, and a sub-agent, which has neither, loses both. The sub-agent switches stay listed on every grant, in their order.
  it("keeps a switch only on a grant whose Agent has what it makes", async () => {
    expect(await grants()).toEqual([
      `agent-app schedules,skills,artifacts,apps,${SUB_AGENT_SWITCHES}`,
      `agent-both create-sub-agents,schedules,skills,artifacts,apps,${SUB_AGENT_SWITCHES}`,
      `agent-none schedules,skills,artifacts,${SUB_AGENT_SWITCHES}`,
      `agent-sub create-sub-agents,schedules,skills,artifacts,${SUB_AGENT_SWITCHES}`,
      `sub-1 schedules,skills,artifacts,${SUB_AGENT_SWITCHES}`,
    ]);
  });

  // TEST_SCENARIO: each Agent's key loses agents:manage and apps:manage exactly where its grant lost the switch, keeps the rest in order, and keeps its sub-agent permissions; a person's key holding both is untouched.
  it("takes the same permissions off each Agent's key, and nothing else", async () => {
    expect(await keys()).toEqual([
      `key-app schedules:manage,skills:manage,skillPublish:manage,artifacts:manage,apps:manage | ${SUB_AGENTS}`,
      `key-both ${ITSELF} | ${SUB_AGENTS}`,
      `key-none schedules:manage,skills:manage,skillPublish:manage,artifacts:manage | ${SUB_AGENTS}`,
      `key-sub agents:manage,schedules:manage,skills:manage,skillPublish:manage,artifacts:manage | ${SUB_AGENTS}`,
      `key-sub1 schedules:manage,skills:manage,skillPublish:manage,artifacts:manage | ${SUB_AGENTS}`,
      "key-user agents:manage,apps:manage | -",
    ]);
  });

  // TEST_SCENARIO: a grant of another Connection whose scope happens to name a switch is not the platform's, and keeps its scope as written.
  it("leaves grants of other Connections alone", async () => {
    expect(
      await rows(
        `SELECT agent_id || ' ' || scope::text AS line FROM connection_grants WHERE connection_id = 'conn-gh'`,
      ),
    ).toEqual([
      'agent-gh {"kind": "github-sign-in", "scope": {"switches": ["apps"]}}',
    ]);
  });
});
