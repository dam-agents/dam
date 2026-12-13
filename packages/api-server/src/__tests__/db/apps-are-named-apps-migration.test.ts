import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, runMigrations } from "db";
import {
  freshDatabase,
  migrationsUpTo,
  type FreshDatabase,
} from "./fresh-database.js";

// TEST_OVERVIEW: the release that names Apps by their new name in what keys and owners store, on a real database. A database is built up to the migration before it, given keys that hold the four permissions on Apps under their old names beside others, and owners with the old feature on or off, and then migrated once more. Each key holds the same permissions under the new names, in the same order, and each owner's switch is kept under the new feature name.

const LAST_BEFORE = 19;

let database: FreshDatabase;
let client: ReturnType<typeof createDb>["sql"];

const migrate = (folder: string): Promise<void> => {
  const quiet = new URL(database.url);
  quiet.searchParams.set("client_min_messages", "warning");
  return runMigrations(quiet.toString(), folder);
};

/* TEST_SCENARIO: key-user holds the old App permissions among others; key-agent is an Agent's key that holds two on its sub-agents and one on itself; key-none holds no App permission; key-roles is the platform's own key, which holds its roles and stores no list. Ada had the feature on and Ben off; Cy turned on another feature. */
const SEED = `
INSERT INTO api_keys (id, owner_sub, name, hash, scopes, agent_id, sub_agent_scopes, holds_roles) VALUES
  ('key-user',  'ada', 'user',  'h-user',  ARRAY['agents:read', 'environments:read', 'environmentMembers:manage', 'environments:manage', 'skills:read'], NULL, NULL, false),
  ('key-agent', 'ada', 'agent', 'h-agent', ARRAY['environmentAddresses:read'], 'agent-1', ARRAY['environments:manage', 'agents:read', 'environments:read'], false),
  ('key-none',  'ada', 'none',  'h-none',  ARRAY['skills:read'], NULL, NULL, false),
  ('key-roles', 'ada', 'roles', 'h-roles', ARRAY[]::text[], 'agent-2', ARRAY[]::text[], true);
INSERT INTO user_features (owner, feature, enabled) VALUES
  ('ada', 'environments', true),
  ('ben', 'environments', false),
  ('cy',  'processes',    true);
`;

const rows = async (query: string): Promise<string[]> =>
  (await client.unsafe<{ line: string }[]>(query)).map((r) => r.line);

beforeAll(async () => {
  database = await freshDatabase({ migrated: false });
  client = createDb(database.url, { poolMax: 2 }).sql;
  const upToBefore = migrationsUpTo(LAST_BEFORE, "apps-are-named-apps");
  const upToThis = migrationsUpTo(LAST_BEFORE + 1, "apps-are-named-apps");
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

describe("the release that names Apps in what keys and owners store", () => {
  // TEST_SCENARIO: every key holds the same permissions, in the same order, with the four on Apps under their new names; a key with none, and the platform's own key, are as they were.
  it("renames the App permissions each key holds, and only those", async () => {
    expect(
      await rows(
        `SELECT id || ' ' || array_to_string(scopes, ',') || ' | ' || coalesce(array_to_string(sub_agent_scopes, ','), '-') AS line FROM api_keys ORDER BY id`,
      ),
    ).toEqual([
      "key-agent appAddresses:read | apps:manage,agents:read,apps:read",
      "key-none skills:read | -",
      "key-roles  | ",
      "key-user agents:read,apps:read,appMembers:manage,apps:manage,skills:read | -",
    ]);
  });

  // TEST_SCENARIO: an owner who had the feature on keeps it on, one who had it off keeps it off, and another feature is untouched.
  it("keeps each owner's switch under the feature's new name", async () => {
    expect(
      await rows(
        `SELECT owner || ' ' || feature || ' ' || enabled AS line FROM user_features ORDER BY owner`,
      ),
    ).toEqual(["ada apps true", "ben apps false", "cy processes true"]);
  });
});
