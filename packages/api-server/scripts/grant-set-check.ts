/**
 * TEST_OVERVIEW: the grant-set write on a real database. The unit suite pins the
 * rollback against a fake; what only a real server can show is that the rows of
 * one set land together or not at all: an insert the database refuses takes the
 * rest of the set with it, a grant the set did not touch keeps its access and
 * scope, and a set that matches writes all of its changes.
 *
 * Run by `mise run //packages/api-server:test:grant-set` against a disposable
 * database with this branch's migrations applied.
 */
import { createDb, sql } from "db";
import { createConnectionsRepository } from "../src/modules/connections/infrastructure/connections-repository.js";
import type { Connection, GrantScope } from "api-server-api";

const url = process.env.GRANT_SET_DATABASE_URL;
if (!url) {
  process.stderr.write(
    "GRANT_SET_DATABASE_URL must point at a disposable database with the migrations applied\n",
  );
  process.exit(2);
}

const { db, sql: client } = createDb(url, { poolMax: 2 });
const repo = createConnectionsRepository(db);

const failures: string[] = [];
let checked = 0;

function check(name: string, ok: boolean, detail = ""): void {
  checked += 1;
  if (ok) process.stdout.write(`  ok   ${name}\n`);
  else {
    failures.push(`${name}${detail ? `: ${detail}` : ""}`);
    process.stdout.write(`  FAIL ${name}${detail ? `: ${detail}` : ""}\n`);
  }
}

const AGENT = "grant-set-check";
const OWNER = "sub-grant-set-check";

function connection(id: string): Connection {
  return {
    id,
    ownerId: OWNER,
    templateId: "custom-header",
    name: id,
    inputs: {},
    auth: {
      kind: "header",
      valueRef: { storeId: "test", path: `secret-of-${id}`, field: "value" },
      headerName: "Authorization",
      valueFormat: "Bearer {value}",
    },
    contributions: [],
  };
}

const ACCESS = { read: "allow" as const, write: "ask" as const, overrides: {} };
const PRIOR_SCOPE: GrantScope = { kind: "platform", reach: "own" };
const OTHER_SCOPE: GrantScope = {
  kind: "github-sign-in",
  scope: { targetId: 42, repositoryIds: [7], permissions: {} },
};

async function granted(): Promise<string[]> {
  return (await repo.listAgentGrants(AGENT)).map((grant) => grant.connectionId);
}

async function main(): Promise<void> {
  for (const id of ["conn-prior", "conn-one", "conn-two"]) {
    if (await repo.get(id, OWNER)) await repo.delete(id, OWNER);
    await repo.insert(connection(id));
  }
  await repo.grant("conn-prior", AGENT, ACCESS, {
    scope: PRIOR_SCOPE,
    derivedKey: "prior-key",
  });

  const refused = await repo
    .grantSet(AGENT, {
      grants: [
        { connectionId: "conn-one", toolAccess: ACCESS },
        { connectionId: "conn-missing", toolAccess: ACCESS },
      ],
      rescopes: [
        {
          connectionId: "conn-prior",
          scope: OTHER_SCOPE,
          derivedKey: "other-key",
        },
      ],
    })
    .then(
      () => null,
      (err: unknown) => err,
    );
  check(
    "an insert the database refuses fails the set",
    refused instanceof Error,
    refused instanceof Error ? undefined : "the set was written",
  );
  check(
    "the row before the failing one is not there",
    !(await granted()).includes("conn-one"),
  );

  const prior = (await repo.listAgentGrants(AGENT)).find(
    (grant) => grant.connectionId === "conn-prior",
  );
  check(
    "a grant the set did not write keeps its scope",
    JSON.stringify(prior?.scope) === JSON.stringify(PRIOR_SCOPE),
    JSON.stringify(prior?.scope),
  );
  check(
    "a grant the set did not write keeps its access",
    JSON.stringify(prior?.toolAccess) === JSON.stringify(ACCESS),
    JSON.stringify(prior?.toolAccess),
  );

  const goneTarget = await repo
    .grantSet(AGENT, {
      grants: [{ connectionId: "conn-two", toolAccess: ACCESS }],
      rescopes: [
        {
          connectionId: "conn-one",
          scope: OTHER_SCOPE,
          derivedKey: "other-key",
        },
      ],
    })
    .then(
      () => null,
      (err: unknown) => err,
    );
  check(
    "a rescope with no grant to change fails the set",
    goneTarget instanceof Error,
    goneTarget instanceof Error ? undefined : "the set was written",
  );
  check(
    "the insert of that set is not there",
    !(await granted()).includes("conn-two"),
  );

  await repo.grantSet(AGENT, {
    grants: [{ connectionId: "conn-two", toolAccess: ACCESS }],
    rescopes: [
      {
        connectionId: "conn-prior",
        scope: OTHER_SCOPE,
        derivedKey: "other-key",
      },
    ],
  });
  const after = (await repo.listAgentGrants(AGENT)).find(
    (grant) => grant.connectionId === "conn-prior",
  );
  check(
    "a set writes its grant and its scope",
    (await granted()).includes("conn-two") &&
      JSON.stringify(after?.scope) === JSON.stringify(OTHER_SCOPE) &&
      after?.derivedKey === "other-key",
    JSON.stringify({ scope: after?.scope, key: after?.derivedKey }),
  );

  for (const id of ["conn-prior", "conn-one", "conn-two"])
    await repo.delete(id, OWNER);
}

main()
  .then(async () => {
    await client.end();
    if (failures.length > 0) {
      process.stdout.write(`\n${checked - failures.length}/${checked} ok\n`);
      for (const failure of failures)
        process.stderr.write(`  FAIL ${failure}\n`);
      process.exit(1);
    }
    process.stdout.write(`\n${checked} checks ok\n`);
  })
  .catch(async (err: unknown) => {
    await client.end().catch(() => {});
    process.stderr.write(
      `${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
    );
    process.exit(1);
  });
