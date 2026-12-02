/**
 * TEST_OVERVIEW: the access entries of an API key on a real database. The unit
 * suite models the store; what only a real server can show is that a key's
 * entries come back as they were written, that deleting an Agent takes it out
 * of every entry that names it and leaves every other entry and key as it
 * was, and that the Agents all keys name are listed from the bindings and the
 * entries alike.
 *
 * Run by `mise run //packages/api-server:test:api-key-access` against a
 * disposable database with this branch's migrations applied.
 */
import { isDeepStrictEqual } from "node:util";

import type { AccessEntry } from "api-server-api";
import { createDb, sql } from "db";
import {
  findActiveApiKeyByHash,
  insertApiKey,
  listScopedAgentIds,
  removeAgentIdFromScopes,
} from "../src/modules/api-keys/infrastructure/api-keys-repository.js";

const url = process.env.API_KEY_ACCESS_DATABASE_URL;
if (!url) {
  process.stderr.write(
    "API_KEY_ACCESS_DATABASE_URL must point at a disposable database with the migrations applied\n",
  );
  process.exit(2);
}

const { db, sql: client } = createDb(url, { poolMax: 2 });
const failures: string[] = [];
let checked = 0;

function check(name: string, got: unknown, want: unknown): void {
  checked += 1;
  const ok = isDeepStrictEqual(got, want);
  if (ok) process.stdout.write(`  ok   ${name}\n`);
  else {
    failures.push(`${name}: got ${JSON.stringify(got)}`);
    process.stdout.write(`  FAIL ${name}: got ${JSON.stringify(got)}\n`);
  }
}

const OWNER = "sub-key-access-check";
const GONE = "agent-key-access-gone";
const KEPT = "agent-key-access-kept";

const STATED: AccessEntry[] = [
  { area: "agents", action: "read", reach: "all" },
  { area: "agents", action: "operate", reach: [GONE, KEPT] },
  { area: "credentials", action: "read", reach: [GONE] },
];

const insert = insertApiKey(db);
const find = findActiveApiKeyByHash(db);

const key = (id: string, over: object) =>
  insert({
    id: `key-access-check-${id}`,
    ownerSub: OWNER,
    name: id,
    hash: `hash-key-access-check-${id}`,
    scopes: [],
    agentIds: [],
    agentId: null,
    access: null,
    expiresAt: null,
    ...over,
  });

const read = async (id: string) =>
  find(`hash-key-access-check-${id}`).then((row) => ({
    agentIds: row?.agentIds,
    access: row?.access,
  }));

async function cleanup(): Promise<void> {
  await db.execute(sql`delete from api_keys where owner_sub = ${OWNER}`);
}

async function main(): Promise<void> {
  await cleanup();
  await key("stated", { access: STATED });
  await key("other", {
    access: [{ area: "agents", action: "operate", reach: [KEPT] }],
  });
  await key("scopes", { scopes: ["agents:read"], agentIds: [GONE, KEPT] });
  await key("open", { scopes: ["agents:read"], agentIds: null });

  check("a key's entries come back as written", await read("stated"), {
    agentIds: [],
    access: STATED,
  });
  check(
    "the agents that keys name come from bindings and entries",
    (await listScopedAgentIds(db)())
      .filter((id) => id === GONE || id === KEPT)
      .sort(),
    [GONE, KEPT],
  );

  await removeAgentIdFromScopes(db)(GONE);

  check(
    "a deleted agent leaves every entry that named it, in order",
    await read("stated"),
    {
      agentIds: [],
      access: [
        { area: "agents", action: "read", reach: "all" },
        { area: "agents", action: "operate", reach: [KEPT] },
        { area: "credentials", action: "read", reach: [] },
      ],
    },
  );
  check("a key that never named it is untouched", await read("other"), {
    agentIds: [],
    access: [{ area: "agents", action: "operate", reach: [KEPT] }],
  });
  check(
    "a key made of scopes loses it from its binding",
    await read("scopes"),
    {
      agentIds: [KEPT],
      access: null,
    },
  );
  check("a key bound to every agent stays so", await read("open"), {
    agentIds: null,
    access: null,
  });
  check(
    "the deleted agent is named by no key",
    (await listScopedAgentIds(db)()).filter((id) => id === GONE),
    [],
  );
}

await main()
  .catch((cause) => {
    failures.push(
      `the run stopped: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  })
  .then(async () => {
    await cleanup().catch(() => {});
    process.stdout.write(
      `\n${checked - failures.length}/${checked} checks passed\n`,
    );
    if (failures.length > 0) {
      process.stderr.write(
        `\nfailures:\n${failures.map((f) => `  - ${f}`).join("\n")}\n`,
      );
      process.exitCode = 1;
    }
  })
  .finally(async () => {
    await client.end({ timeout: 5 });
  });
