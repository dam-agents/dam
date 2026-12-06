/**
 * TEST_OVERVIEW: real-PostgreSQL check for a Config save racing a runtime hello,
 * run by `mise run //packages/api-server:test:harness-config-concurrency`
 * against a disposable database with this branch's migrations applied.
 *
 * It drives the actual repositories and services over separate connections and
 * asserts transaction outcomes — no deadlock, both transactions commit, and the
 * Agent's declaration holds the saved mode — rather than the order of mocked
 * calls, which cannot show a PostgreSQL lock cycle.
 */
import { createDb, sql } from "db";
import {
  createAgentsRuntimeRepo,
  createOutboxRepo,
} from "../src/modules/runtime-delivery/infrastructure/outbox-repo.js";
import { createHarnessConfigEventQueue } from "../src/modules/harness-config/infrastructure/config-event-queue.js";
import { createHarnessConfigSnapshotRepo } from "../src/modules/harness-config/infrastructure/snapshot-repo.js";
import { createHarnessConfigService } from "../src/modules/harness-config/services/harness-config-service.js";

const url = process.env.HARNESS_CONFIG_DATABASE_URL;
if (!url) {
  process.stderr.write(
    "HARNESS_CONFIG_DATABASE_URL must point at a disposable database with the migrations applied\n",
  );
  process.exit(2);
}

const HARNESS = "claude-code";

const { db, sql: client } = createDb(url);
const outboxRepo = createOutboxRepo(db);
const agentsRuntimeRepo = createAgentsRuntimeRepo(db);
const snapshotRepo = createHarnessConfigSnapshotRepo(db);
const eventQueue = createHarnessConfigEventQueue({ db, outboxRepo });

const failures: string[] = [];
let checked = 0;
function check(name: string, ok: boolean, detail = "") {
  checked += 1;
  if (ok) process.stdout.write(`  ok   ${name}\n`);
  else {
    failures.push(`${name}${detail ? `: ${detail}` : ""}`);
    process.stdout.write(`  FAIL ${name}${detail ? `: ${detail}` : ""}\n`);
  }
}

let seq = 0;
const unique = (prefix: string) => `${prefix}-${Date.now()}-${++seq}`;

/** UNIT_BOUNDARY_DESCRIPTION: fills every NOT NULL column the caller did not set, so fixtures survive schema changes. */
async function insertRow(
  table: string,
  values: Record<string, unknown>,
): Promise<void> {
  const columns = (await db.execute(sql`
    SELECT column_name, data_type, is_nullable, column_default
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ${table}
    ORDER BY ordinal_position
  `)) as unknown as {
    column_name: string;
    data_type: string;
    is_nullable: string;
    column_default: string | null;
  }[];
  const row: Record<string, unknown> = { ...values };
  for (const column of columns) {
    if (row[column.column_name] !== undefined) continue;
    if (column.is_nullable === "YES" || column.column_default !== null)
      continue;
    if (column.data_type === "jsonb") row[column.column_name] = {};
    else if (column.data_type.startsWith("timestamp"))
      row[column.column_name] = new Date();
    else if (column.data_type === "boolean") row[column.column_name] = false;
    else if (column.data_type === "ARRAY") row[column.column_name] = [];
    else if (/int|numeric|double|real/.test(column.data_type))
      row[column.column_name] = 0;
    else row[column.column_name] = "x";
  }
  const keys = Object.keys(row);
  await db.execute(sql`
    INSERT INTO ${sql.raw(`"${table}"`)}
      (${sql.raw(keys.map((k) => `"${k}"`).join(", "))})
    VALUES (${sql.join(
      keys.map((k) => {
        const value = row[k];
        return value && typeof value === "object" && !(value instanceof Date)
          ? sql`${JSON.stringify(value)}::jsonb`
          : sql`${value}`;
      }),
      sql`, `,
    )})
  `);
}

async function agent(mode: string) {
  const id = unique("agent");
  const snapshot = {
    mode,
    model: null,
    configOptions: {},
    availableModels: null,
    capturedAt: new Date().toISOString(),
    confirmed: false,
  };
  await insertRow("agents", { id, harness_config_snapshot: snapshot });
  return id;
}

async function declaration(agentId: string): Promise<string | null> {
  const rows = (await db.execute(sql`
    SELECT coalesce(
      harness_config_snapshot -> 'harnesses' -> ${HARNESS} ->> 'mode',
      harness_config_snapshot ->> 'mode'
    ) AS mode
    FROM agents WHERE id = ${agentId}
  `)) as unknown as { mode: string | null }[];
  return rows[0]?.mode ?? null;
}

const service = createHarnessConfigService({
  surface: "check",
  eventQueue,
  runtimeMutator: { enqueueAfterCommit: async () => {} } as never,
  snapshotRepo,
  pairRepo: {} as never,
  catalog: { harnesses: [] } as never,
  ownerSub: "owner-check",
  isOwnedAgent: async () => true,
  getCapabilities: async () => ({
    harnessConfig: true,
    harnesses: [{ name: HARNESS, harnessConfig: true, sessionModel: false }],
  }),
  ownerCatalog: async () => ({ providers: [] }) as never,
  specHarness: async () => undefined,
  isSettled: async () => true,
  hiddenHarnesses: async () => new Set(),
  publishDefaults: async () => {},
  resolveProfile: async () => null,
});

async function main() {
  process.stdout.write("hello against the Config save\n");
  const agentId = await agent("auto");
  let helloDone!: () => void;
  const helloHeld = new Promise<void>((done) => {
    helloDone = done;
  });
  let writerDone!: () => void;
  const writerStart = new Promise<void>((done) => {
    writerDone = done;
  });
  /* TEST_SCENARIO: hello's transaction as hello-handler runs it: the Agent's row, then the outbox row. */
  const hello = db.transaction(async (tx) => {
    await agentsRuntimeRepo.upsertHello(
      {
        agentId,
        protocolVersion: "1",
        capabilities: { harnessConfig: true },
        agentRuntimeVersion: "check",
      },
      tx,
    );
    helloDone();
    await writerStart;
    await outboxRepo.bumpVersion(agentId, tx);
  });
  await helloHeld;
  const outcome = (async () => {
    await service.apply(agentId, { mode: "plan" });
    return (await declaration(agentId)) === "plan";
  })();
  await new Promise((done) => setTimeout(done, 150));
  writerDone();
  const [helloResult, writerResult] = await Promise.allSettled([
    hello,
    outcome,
  ]);
  check(
    "config save: hello commits",
    helloResult.status === "fulfilled",
    helloResult.status === "rejected" ? String(helloResult.reason) : "",
  );
  check(
    "config save: the writer commits",
    writerResult.status === "fulfilled" && writerResult.value === true,
    writerResult.status === "rejected" ? String(writerResult.reason) : "",
  );
}

try {
  await main();
} finally {
  await client.end({ timeout: 0 });
}

process.stdout.write(
  failures.length === 0
    ? `\nall ${checked} checks passed\n`
    : `\n${failures.length} of ${checked} checks failed:\n${failures.map((f) => `  - ${f}`).join("\n")}\n`,
);
process.exit(failures.length === 0 ? 0 : 1);
