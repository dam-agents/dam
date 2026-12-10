/**
 * TEST_OVERVIEW: the network rules a Connection brings, on a real database.
 * The unit suite pins the decisions against a fake; what only a real server
 * can show is what the rows are afterwards. A rule the platform withdraws is
 * gone. A rule a person removed stays as a row that keeps it out, and no
 * later sync writes it again. A host the principal that granted a Connection
 * did not reach is recorded as kept out. And one sync is one transaction: a
 * sync that fails halfway leaves no rule and no kept-out record behind.
 *
 * Run by `mise run //packages/api-server:test:connection-rules` against a
 * disposable database with this branch's migrations applied.
 */
import { createDb, sql } from "db";
import { createConnectionRulesSyncAdapter } from "../src/modules/egress-rules/compose.js";
import { createEgressRulesRepository } from "../src/modules/egress-rules/infrastructure/egress-rules-repository.js";

const url = process.env.CONNECTION_RULES_DATABASE_URL;
if (!url) {
  process.stderr.write(
    "CONNECTION_RULES_DATABASE_URL must point at a disposable database with the migrations applied\n",
  );
  process.exit(2);
}

const { db, sql: client } = createDb(url, { poolMax: 2 });
const sync = createConnectionRulesSyncAdapter(db);
const repo = createEgressRulesRepository(db);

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

const AGENT = "connection-rules-check";
const OWNER = "sub-connection-rules-check";
const ACTING = "connection-rules-check-parent";
const WEATHER = { hosts: [{ host: "api.weather.test" }] };
const NEWS = { hosts: [{ host: "api.news.test" }] };
const OWNED = new Set(["weather", "news"]);

const rows = async (): Promise<string> =>
  (
    await db.execute<{ row: string }>(
      sql`SELECT status || ' ' || source || ' ' || host || ' by ' || decided_by AS row FROM egress_rules WHERE agent_id = ${AGENT} ORDER BY 1`,
    )
  )
    .map((r) => r.row)
    .join("; ");

const grant = (
  grants: Record<string, { hosts: { host: string }[] }>,
  keepOut?: (connectionId: string, allow: { host: string }) => boolean,
  decidedBy = OWNER,
) =>
  sync.syncForAgent({
    agentId: AGENT,
    decidedBy,
    grants: new Map(Object.entries(grants)),
    ownedSourceIds: OWNED,
    ...(keepOut ? { keepOut } : {}),
  });

async function main(): Promise<void> {
  await repo.deleteForAgent(AGENT);

  await grant({ weather: WEATHER });
  check(
    "a Connection's host is written as an active rule",
    (await rows()) === `active connection:weather api.weather.test by ${OWNER}`,
    await rows(),
  );

  await grant({});
  check(
    "a rule the platform withdraws leaves no row",
    (await rows()) === "",
    await rows(),
  );

  await grant({ weather: WEATHER });
  const [written] = await repo.listConnectionDerivedForAgent(AGENT);
  await repo.revoke(written!.id);
  await grant({ weather: WEATHER, news: NEWS });
  check(
    "a rule a person removed is not written again when Connections change",
    (await rows()) ===
      `active connection:news api.news.test by ${OWNER}; revoked connection:weather api.weather.test by ${OWNER}`,
    await rows(),
  );

  await grant({ news: NEWS });
  await grant({ weather: WEATHER, news: NEWS });
  check(
    "it stays out when the Connection is taken away and granted again",
    (await rows()) ===
      `active connection:news api.news.test by ${OWNER}; revoked connection:weather api.weather.test by ${OWNER}`,
    await rows(),
  );

  await repo.deleteForAgent(AGENT);
  await grant(
    { weather: WEATHER, news: NEWS },
    (connectionId) => connectionId === "weather",
    ACTING,
  );
  check(
    "a host the granting principal does not reach is recorded as kept out, for that principal",
    (await rows()) ===
      `active connection:news api.news.test by ${ACTING}; revoked connection:weather api.weather.test by ${ACTING}`,
    await rows(),
  );

  await grant({ weather: WEATHER, news: NEWS });
  check(
    "a later sync with no granting principal leaves it out",
    (await rows()) ===
      `active connection:news api.news.test by ${ACTING}; revoked connection:weather api.weather.test by ${ACTING}`,
    await rows(),
  );

  await repo.deleteForAgent(AGENT);
  const failed = await grant(
    { weather: WEATHER, news: NEWS },
    (connectionId) => {
      if (connectionId === "news")
        throw new Error("the reach could not be read");
      return true;
    },
  ).then(
    () => false,
    () => true,
  );
  check("a sync whose check fails halfway fails", failed);
  check(
    "a failed sync leaves no rule and no kept-out record",
    (await rows()) === "",
    await rows(),
  );

  await repo.deleteForAgent(AGENT);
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
