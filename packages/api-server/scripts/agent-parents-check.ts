/**
 * TEST_OVERVIEW: the table of parents on a real database. The role an Agent
 * holds on its sub-agents comes from this table alone, so what must never be
 * false is held by the table itself, and only a real server can show it: a
 * sub-agent has one parent, which never changes; sub-agents are one level
 * deep, also when two writes that would nest arrive together; and the limit
 * of sub-agents per Agent holds when many creates arrive together. A new
 * sub-agent's tool approval is its parent's, copied only within one owner.
 *
 * Run by `mise run //packages/api-server:test:agent-parents` against a
 * disposable database with this branch's migrations applied.
 */
import { createDb, sql } from "db";
import { createAgentParentsRepository } from "../src/modules/agents/infrastructure/agent-parents-repository.js";
import { createSubPseudonymizer } from "../src/core/sub-pseudonymizer.js";
import { createToolApprovalCopier } from "../src/modules/harness-config/infrastructure/tool-approval-copier.js";

const url = process.env.AGENT_PARENTS_DATABASE_URL;
if (!url) {
  process.stderr.write(
    "AGENT_PARENTS_DATABASE_URL must point at a disposable database with the migrations applied\n",
  );
  process.exit(2);
}

const { db, sql: client } = createDb(url, { poolMax: 8 });
const repo = createAgentParentsRepository(db);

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

const refused = (work: Promise<unknown>): Promise<boolean> =>
  work.then(
    () => false,
    () => true,
  );

const rows = async (): Promise<string> =>
  (
    await db.execute<{ pair: string }>(
      sql`SELECT agent_id || '<' || parent_agent_id AS pair FROM agent_parents ORDER BY 1`,
    )
  )
    .map((r) => r.pair)
    .join(" ");

async function main(): Promise<void> {
  await db.execute(sql`DELETE FROM agent_parents`);

  check(
    "a sub-agent is recorded under its parent",
    (await repo.record("tester", "builder", 10)) === "recorded" &&
      (await repo.parentOf("tester")) === "builder" &&
      (await repo.parentOf("builder")) === null,
  );
  check(
    "a second parent for the same sub-agent is refused",
    (await refused(repo.record("tester", "scratch", 10))) &&
      (await repo.parentOf("tester")) === "builder",
  );
  check(
    "an Agent is never its own parent",
    await refused(repo.record("solo", "solo", 10)),
  );
  check(
    "a sub-agent holds no sub-agent",
    (await repo.record("helper", "tester", 10)) === "nested",
  );
  check(
    "an Agent that holds sub-agents is no sub-agent",
    (await repo.record("builder", "root", 10)) === "nested",
  );
  check(
    "a parent never changes",
    (await refused(
      db.execute(
        sql`UPDATE agent_parents SET parent_agent_id = 'scratch' WHERE agent_id = 'tester'`,
      ),
    )) && (await repo.parentOf("tester")) === "builder",
  );
  check(
    "a sub-agent's id never changes",
    await refused(
      db.execute(
        sql`UPDATE agent_parents SET agent_id = 'other' WHERE agent_id = 'tester'`,
      ),
    ),
  );
  check(
    "a write under another isolation level is refused",
    await refused(
      db.transaction(
        (tx) =>
          tx.execute(
            sql`INSERT INTO agent_parents (agent_id, parent_agent_id) VALUES ('late', 'builder')`,
          ),
        { isolationLevel: "repeatable read" },
      ),
    ),
  );
  check("nothing refused was written", (await rows()) === "tester<builder");

  /* UNIT_BOUNDARY_DESCRIPTION: two writes that would make two levels together, a under b while b goes under c, arrive at once, many times over. Whichever commits first stands, and the other is refused: never both. */
  let nestedTogether = 0;
  for (let round = 0; round < 20; round++) {
    const [a, b, c] = [`a${round}`, `b${round}`, `c${round}`];
    const answers = await Promise.all([
      repo.record(a, b, 10),
      repo.record(b, c, 10),
    ]);
    if (answers.filter((answer) => answer === "recorded").length !== 1)
      nestedTogether += 1;
    await repo.forget(a);
    await repo.forget(b);
  }
  check(
    "two writes that would nest together never both stand",
    nestedTogether === 0,
    `${nestedTogether} of 20 rounds wrote two levels`,
  );

  /* UNIT_BOUNDARY_DESCRIPTION: twenty creates for one parent arrive at once with a limit of three: three are recorded, each of the others is told the parent holds too many. */
  const crowd = await Promise.all(
    Array.from({ length: 20 }, (_, i) => repo.record(`crowd-${i}`, "hub", 3)),
  );
  check(
    "the limit holds when many creates arrive together",
    crowd.filter((answer) => answer === "recorded").length === 3 &&
      crowd.filter((answer) => answer === "tooMany").length === 17 &&
      (await repo.subAgentsOf("hub")).length === 3,
    JSON.stringify(crowd),
  );
  check(
    "the limit counts one parent's sub-agents only",
    (await repo.record("other-1", "other-hub", 3)) === "recorded",
  );

  await repo.forget("hub");
  check(
    "forgetting a parent forgets the rows that name it",
    (await repo.subAgentsOf("hub")).length === 0,
  );
  await repo.forget("tester");
  check(
    "forgetting a sub-agent forgets its row and no other",
    (await repo.parentOf("tester")) === null &&
      (await repo.parentOf("other-1")) === "other-hub",
  );

  check(
    "a row just written is not yet listed to the sweep",
    !(await repo.namedAgentIds()).includes("other-1"),
  );
  await db.execute(
    sql`ALTER TABLE agent_parents DISABLE TRIGGER agent_parents_guard`,
  );
  await db.execute(
    sql`UPDATE agent_parents SET created_at = now() - interval '1 hour' WHERE agent_id = 'other-1'`,
  );
  await db.execute(
    sql`ALTER TABLE agent_parents ENABLE TRIGGER agent_parents_guard`,
  );
  const named = await repo.namedAgentIds();
  check(
    "an older row names its sub-agent and its parent to the sweep",
    named.includes("other-1") && named.includes("other-hub"),
    JSON.stringify(named),
  );

  await db.execute(sql`DELETE FROM agent_parents`);
  await toolApprovalCopy();
}

/* UNIT_BOUNDARY_DESCRIPTION: the copy of a parent's tool approval onto a new sub-agent, on the real agents table: it writes the sub-agent's row whether or not the saga wrote it yet, copies nothing from an Agent that holds none, and never reads or writes an Agent of another owner. */
async function toolApprovalCopy(): Promise<void> {
  const pseudo = createSubPseudonymizer("agent-parents-check");
  const ada = pseudo.hashSub("ada");
  const ben = pseudo.hashSub("ben");
  const copy = createToolApprovalCopier(db, pseudo, "ada");
  const approvalOf = async (id: string): Promise<string | null | undefined> =>
    (
      await db.execute<{ tool_approval: string | null }>(
        sql`SELECT tool_approval FROM agents WHERE id = ${id}`,
      )
    )[0]?.tool_approval;
  await db.execute(
    sql`DELETE FROM agents WHERE id IN ('ta-builder', 'ta-plain', 'ta-tester', 'ta-made', 'ta-bens', 'ta-other')`,
  );
  await db.execute(
    sql`INSERT INTO agents (id, owner_sub, tool_approval) VALUES ('ta-builder', ${ada}, 'ask'), ('ta-plain', ${ada}, NULL), ('ta-made', ${ada}, NULL), ('ta-bens', ${ben}, 'bypass'), ('ta-other', ${ben}, NULL)`,
  );

  await copy("ta-builder", "ta-tester");
  check(
    "a sub-agent whose row is not written yet gets its parent's tool approval",
    (await approvalOf("ta-tester")) === "ask",
  );
  await copy("ta-builder", "ta-made");
  check(
    "a sub-agent whose row the saga wrote gets its parent's tool approval",
    (await approvalOf("ta-made")) === "ask",
  );
  await copy("ta-plain", "ta-fresh");
  check(
    "a parent that holds none copies nothing",
    (await approvalOf("ta-fresh")) === undefined,
  );
  await copy("ta-bens", "ta-tester");
  check(
    "another owner's Agent is never read",
    (await approvalOf("ta-tester")) === "ask",
  );
  check(
    "another owner's Agent is never written, and the copy says so",
    (await refused(copy("ta-builder", "ta-other"))) &&
      (await approvalOf("ta-other")) === null,
  );
  await db.execute(
    sql`DELETE FROM agents WHERE id IN ('ta-builder', 'ta-plain', 'ta-tester', 'ta-made', 'ta-bens', 'ta-other', 'ta-fresh')`,
  );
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
