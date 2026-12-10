import {
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, runMigrations } from "db";
import {
  MIGRATIONS_FOLDER,
  freshDatabase,
  type FreshDatabase,
} from "./fresh-database.js";

// TEST_OVERVIEW: the release that takes Agent Editors off every Agent that acts as its owner on the platform, on a real database. A database is built up to the migration before it, filled with Agents that are both shared and acting as their owner, one only shared, one only acting as its owner, and then migrated once more. Only the Agents that were both lose their editors, and each removal is recorded with the Agent, the email, when, and why. An Agent acts as its owner when it holds a grant of the platform Connection with no scope or no key of its own, a grant made before scopes existed included.

const LAST_BEFORE = 18;

let database: FreshDatabase;
let client: ReturnType<typeof createDb>["sql"];

const migrate = (folder: string): Promise<void> => {
  const quiet = new URL(database.url);
  quiet.searchParams.set("client_min_messages", "warning");
  return runMigrations(quiet.toString(), folder);
};

function migrationsUpTo(last: number): string {
  const dir = mkdtempSync(join(tmpdir(), "owner-agent-never-shared-"));
  cpSync(MIGRATIONS_FOLDER, dir, { recursive: true });
  const journalPath = join(dir, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
    entries: { idx: number; tag: string }[];
  };
  const dropped = journal.entries.filter((e) => e.idx > last);
  journal.entries = journal.entries.filter((e) => e.idx <= last);
  writeFileSync(journalPath, `${JSON.stringify(journal, null, 2)}\n`);
  for (const entry of dropped) rmSync(join(dir, `${entry.tag}.sql`));
  const left = readdirSync(dir).filter((f) => f.endsWith(".sql"));
  if (left.length !== last + 1)
    throw new Error(
      `expected ${last + 1} migrations in the copy, found ${left.length}`,
    );
  return dir;
}

/* TEST_SCENARIO: legacy-both holds the platform Connection with a grant from before scopes, no scope and no key; cleared-both had its scope cleared, so it holds a key but no scope; both of them have editors. only-shared holds the platform Connection as itself and has editors. only-owner acts as its owner and has none. other-null holds another Connection with no scope, which is no platform Connection, and has editors. */
const SEED = `
INSERT INTO connections (id, owner, template_id, name, inputs, auth, contributions) VALUES
  ('conn-dam',   'ada', 'dam',           'dam',   '{}', '{"kind":"header"}', '[]'),
  ('conn-other', 'ada', 'custom-header', 'other', '{}', '{"kind":"header"}', '[]');
INSERT INTO connection_grants (connection_id, agent_id, scope, derived_key) VALUES
  ('conn-dam',   'legacy-both',  NULL, NULL),
  ('conn-dam',   'cleared-both', NULL, 'agent-cleared-both'),
  ('conn-dam',   'only-shared',  '{"kind":"platform","reach":"own"}', 'agent-only-shared'),
  ('conn-dam',   'only-owner',   NULL, NULL),
  ('conn-other', 'other-null',   NULL, NULL);
INSERT INTO agent_editors (agent_id, email) VALUES
  ('legacy-both',  'ben@example.test'),
  ('legacy-both',  'cy@example.test'),
  ('cleared-both', 'ben@example.test'),
  ('only-shared',  'ben@example.test'),
  ('other-null',   'cy@example.test');
`;

const rows = async (query: string): Promise<string[]> =>
  (await client.unsafe<{ line: string }[]>(query)).map((r) => r.line);

let before: number;

beforeAll(async () => {
  database = await freshDatabase({ migrated: false });
  client = createDb(database.url, { poolMax: 2 }).sql;
  const upToBefore = migrationsUpTo(LAST_BEFORE);
  const upToThis = migrationsUpTo(LAST_BEFORE + 1);
  try {
    await migrate(upToBefore);
    await client.unsafe(SEED);
    before = Date.now();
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

describe("the release that takes editors off an Agent that acts as its owner", () => {
  // TEST_SCENARIO: legacy-both and cleared-both were shared and acted as their owner, so their editors go. only-shared acts as itself and keeps its editor; other-null holds no platform Connection and keeps its editor.
  it("takes the editors off only the Agents that were both", async () => {
    expect(
      await rows(
        `SELECT agent_id || ' ' || email AS line FROM agent_editors ORDER BY 1`,
      ),
    ).toEqual(["only-shared ben@example.test", "other-null cy@example.test"]);
  });

  // TEST_SCENARIO: each removal is recorded with its Agent, its email and the rule that made it, at the time the release ran, so the owner reads on the People page who lost access and why.
  it("records each removal, with when and why", async () => {
    expect(
      await rows(
        `SELECT agent_id || ' ' || email || ' ' || reason AS line FROM removed_agent_editors ORDER BY 1`,
      ),
    ).toEqual([
      "cleared-both ben@example.test acts-as-owner",
      "legacy-both ben@example.test acts-as-owner",
      "legacy-both cy@example.test acts-as-owner",
    ]);
    const [stamp] = await client.unsafe<{ ms: string }[]>(
      `SELECT (extract(epoch FROM min(removed_at)) * 1000)::bigint::text AS ms FROM removed_agent_editors`,
    );
    expect(Number(stamp!.ms)).toBeGreaterThanOrEqual(before - 1000);
  });

  // TEST_SCENARIO: the release changes no grant: the Agents that acted as their owner still do, and the owner narrows them when they want to share them again.
  it("changes no grant", async () => {
    expect(
      await rows(
        `SELECT agent_id || ' ' || coalesce(derived_key, '-') AS line FROM connection_grants ORDER BY 1`,
      ),
    ).toEqual([
      "cleared-both agent-cleared-both",
      "legacy-both -",
      "only-owner -",
      "only-shared agent-only-shared",
      "other-null -",
    ]);
  });
});
