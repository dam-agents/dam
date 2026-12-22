import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, runMigrations } from "db";
import {
  freshDatabase,
  migrationsUpTo,
  type FreshDatabase,
} from "./fresh-database.js";

// TEST_OVERVIEW: the release that stores each skill ref with the normalised URL of its source, on a real database. A database is built up to the migration before it, given refs stored with capitalised and otherwise unnormalised github.com URLs, some of them beside a second ref for the same skill, and then migrated once more. Each github.com ref names the normalised URL, an agent holds each skill once, the ref installed last, and refs on other hosts or in other forms are as they were.

const LAST_BEFORE = 27;

let database: FreshDatabase;
let client: ReturnType<typeof createDb>["sql"];

const migrate = (folder: string): Promise<void> => {
  const quiet = new URL(database.url);
  quiet.searchParams.set("client_min_messages", "warning");
  return runMigrations(quiet.toString(), folder);
};

/* TEST_SCENARIO: agent-1 got mitigation from the kit's capitalised URL, then again from the lower-case source, and transpile only from the kit; agent-2 holds a newer capitalised ref beside an older lower-case one; agent-3 holds refs written with www, .git and a trailing slash, one on another host, and one that names a browse URL. */
const SEED = `
INSERT INTO agent_skills (agent_id, source, name, version, installed_at) VALUES
  ('agent-1', 'https://github.com/Qiskit/skills', 'mitigation', 'd031f75', '2026-01-01'),
  ('agent-1', 'https://github.com/qiskit/skills', 'mitigation', 'f6312f4', '2026-06-01'),
  ('agent-1', 'https://github.com/Qiskit/skills', 'transpile',  'd031f75', '2026-01-01'),
  ('agent-2', 'https://github.com/qiskit/skills', 'mitigation', 'old',     '2026-01-01'),
  ('agent-2', 'https://github.com/Qiskit/Skills', 'mitigation', 'new',     '2026-06-01'),
  ('agent-3', 'https://www.github.com/Acme/Tools.git/', 'docx', 'v1',      '2026-01-01'),
  ('agent-3', 'https://gitlab.com/Acme/Tools',          'docx', 'v1',      '2026-01-01'),
  ('agent-3', 'https://github.com/Acme/Tools/tree/main', 'pdf', 'v1',      '2026-01-01');
`;

const rows = async (query: string): Promise<string[]> =>
  (await client.unsafe<{ line: string }[]>(query)).map((r) => r.line);

beforeAll(async () => {
  database = await freshDatabase({ migrated: false });
  client = createDb(database.url, { poolMax: 2 }).sql;
  const upToBefore = migrationsUpTo(LAST_BEFORE, "skill-refs-normalised");
  const upToThis = migrationsUpTo(LAST_BEFORE + 1, "skill-refs-normalised");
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

describe("the release that stores skill refs with their normalised source URL", () => {
  const refsOf = (agentId: string) =>
    rows(
      `SELECT name || ' ' || source || ' ' || version AS line FROM agent_skills WHERE agent_id = '${agentId}' ORDER BY name, source`,
    );

  // TEST_SCENARIO: the kit's capitalised refs name the lower-case URL, and of the two mitigation refs only the one installed last, from the source, is kept.
  it("rewrites capitalised github.com refs and keeps the ref installed last", async () => {
    expect(await refsOf("agent-1")).toEqual([
      "mitigation https://github.com/qiskit/skills f6312f4",
      "transpile https://github.com/qiskit/skills d031f75",
    ]);
  });

  // TEST_SCENARIO: when the capitalised ref is the newer one, it is the one kept, under the lower-case URL.
  it("keeps the newer ref when it is the capitalised one", async () => {
    expect(await refsOf("agent-2")).toEqual([
      "mitigation https://github.com/qiskit/skills new",
    ]);
  });

  // TEST_SCENARIO: www, .git and a trailing slash are dropped as the source normalises them; a ref on another host and a ref that names a browse URL are left as they were.
  it("normalises only the plain github.com repository form", async () => {
    expect(await refsOf("agent-3")).toEqual([
      "docx https://github.com/acme/tools v1",
      "docx https://gitlab.com/Acme/Tools v1",
      "pdf https://github.com/Acme/Tools/tree/main v1",
    ]);
  });
});
