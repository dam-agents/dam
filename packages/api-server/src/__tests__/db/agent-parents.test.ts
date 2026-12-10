import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, sql } from "db";
import { createAgentParentsRepository } from "../../modules/agents/infrastructure/agent-parents-repository.js";
import { createSubPseudonymizer } from "../../core/sub-pseudonymizer.js";
import { createToolApprovalCopier } from "../../modules/harness-config/infrastructure/tool-approval-copier.js";
import { freshDatabase, type FreshDatabase } from "./fresh-database.js";

// TEST_OVERVIEW: the table of parents on a real database. The role an Agent holds on its sub-agents comes from this table alone, so what must never be false is held by the table itself, and only a real server can show it: a sub-agent has one parent, which never changes; sub-agents are one level deep, also when two writes that would nest arrive together; and the limit of sub-agents per Agent holds when many creates arrive together. A new sub-agent's tool approval is its parent's, copied only within one owner.

let database: FreshDatabase;
let connections: ReturnType<typeof createDb>;
let db: ReturnType<typeof createDb>["db"];
let repo: ReturnType<typeof createAgentParentsRepository>;

beforeAll(async () => {
  database = await freshDatabase();
  connections = createDb(database.url, { poolMax: 8 });
  db = connections.db;
  repo = createAgentParentsRepository(db);
});

afterAll(async () => {
  await connections?.sql.end({ timeout: 5 });
  await database?.drop();
});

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

describe("the table of parents", () => {
  it("a sub-agent is recorded under its parent", async () => {
    expect(await repo.record("tester", "builder", 10)).toBe("recorded");
    expect(await repo.parentOf("tester")).toBe("builder");
    expect(await repo.parentOf("builder")).toBeNull();
  });

  it("a second parent for the same sub-agent is refused", async () => {
    expect(await refused(repo.record("tester", "scratch", 10))).toBe(true);
    expect(await repo.parentOf("tester")).toBe("builder");
  });

  it("an Agent is never its own parent", async () => {
    expect(await refused(repo.record("solo", "solo", 10))).toBe(true);
  });

  it("a sub-agent holds no sub-agent", async () => {
    expect(await repo.record("helper", "tester", 10)).toBe("nested");
  });

  it("an Agent that holds sub-agents is no sub-agent", async () => {
    expect(await repo.record("builder", "root", 10)).toBe("nested");
  });

  it("a parent never changes", async () => {
    expect(
      await refused(
        db.execute(
          sql`UPDATE agent_parents SET parent_agent_id = 'scratch' WHERE agent_id = 'tester'`,
        ),
      ),
    ).toBe(true);
    expect(await repo.parentOf("tester")).toBe("builder");
  });

  it("a sub-agent's id never changes", async () => {
    expect(
      await refused(
        db.execute(
          sql`UPDATE agent_parents SET agent_id = 'other' WHERE agent_id = 'tester'`,
        ),
      ),
    ).toBe(true);
  });

  it("a write under another isolation level is refused", async () => {
    expect(
      await refused(
        db.transaction(
          (tx) =>
            tx.execute(
              sql`INSERT INTO agent_parents (agent_id, parent_agent_id) VALUES ('late', 'builder')`,
            ),
          { isolationLevel: "repeatable read" },
        ),
      ),
    ).toBe(true);
  });

  it("nothing refused was written", async () => {
    expect(await rows()).toBe("tester<builder");
  });

  /* TEST_SCENARIO: two writes that would make two levels together, a under b while b goes under c, arrive at once, many times over. Whichever commits first stands, and the other is refused: never both. */
  it("two writes that would nest together never both stand", async () => {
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
    expect(
      nestedTogether,
      `${nestedTogether} of 20 rounds wrote two levels`,
    ).toBe(0);
  });

  /* TEST_SCENARIO: twenty creates for one parent arrive at once with a limit of three: three are recorded, each of the others is told the parent holds too many. */
  it("the limit holds when many creates arrive together", async () => {
    const crowd = await Promise.all(
      Array.from({ length: 20 }, (_, i) => repo.record(`crowd-${i}`, "hub", 3)),
    );
    expect(
      crowd.filter((answer) => answer === "recorded").length,
      JSON.stringify(crowd),
    ).toBe(3);
    expect(
      crowd.filter((answer) => answer === "tooMany").length,
      JSON.stringify(crowd),
    ).toBe(17);
    expect(await repo.subAgentsOf("hub")).toHaveLength(3);
  });

  it("the limit counts one parent's sub-agents only", async () => {
    expect(await repo.record("other-1", "other-hub", 3)).toBe("recorded");
  });

  it("forgetting a parent forgets the rows that name it", async () => {
    await repo.forget("hub");
    expect(await repo.subAgentsOf("hub")).toHaveLength(0);
  });

  it("forgetting a sub-agent forgets its row and no other", async () => {
    await repo.forget("tester");
    expect(await repo.parentOf("tester")).toBeNull();
    expect(await repo.parentOf("other-1")).toBe("other-hub");
  });

  it("a row just written is not yet listed to the sweep", async () => {
    expect(await repo.namedAgentIds()).not.toContain("other-1");
  });

  it("an older row names its sub-agent and its parent to the sweep", async () => {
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
    expect(named).toContain("other-1");
    expect(named).toContain("other-hub");
  });
});

/* TEST_SCENARIO: the copy of a parent's tool approval onto a new sub-agent, on the real agents table: it writes the sub-agent's row whether or not the saga wrote it yet, copies nothing from an Agent that holds none, and never reads or writes an Agent of another owner. */
describe("the copy of a parent's tool approval", () => {
  let copy: ReturnType<typeof createToolApprovalCopier>;
  const approvalOf = async (id: string): Promise<string | null | undefined> =>
    (
      await db.execute<{ tool_approval: string | null }>(
        sql`SELECT tool_approval FROM agents WHERE id = ${id}`,
      )
    )[0]?.tool_approval;

  beforeAll(async () => {
    await db.execute(sql`DELETE FROM agent_parents`);
    const pseudo = createSubPseudonymizer("agent-parents-check");
    const ada = pseudo.hashSub("ada");
    const ben = pseudo.hashSub("ben");
    copy = createToolApprovalCopier(db, pseudo, "ada");
    await db.execute(
      sql`INSERT INTO agents (id, owner_sub, tool_approval) VALUES ('ta-builder', ${ada}, 'ask'), ('ta-plain', ${ada}, NULL), ('ta-made', ${ada}, NULL), ('ta-bens', ${ben}, 'bypass'), ('ta-other', ${ben}, NULL)`,
    );
  });

  it("a sub-agent whose row is not written yet gets its parent's tool approval", async () => {
    await copy("ta-builder", "ta-tester");
    expect(await approvalOf("ta-tester")).toBe("ask");
  });

  it("a sub-agent whose row the saga wrote gets its parent's tool approval", async () => {
    await copy("ta-builder", "ta-made");
    expect(await approvalOf("ta-made")).toBe("ask");
  });

  it("a parent that holds none copies nothing", async () => {
    await copy("ta-plain", "ta-fresh");
    expect(await approvalOf("ta-fresh")).toBeUndefined();
  });

  it("another owner's Agent is never read", async () => {
    await copy("ta-bens", "ta-tester");
    expect(await approvalOf("ta-tester")).toBe("ask");
  });

  it("another owner's Agent is never written, and the copy says so", async () => {
    expect(await refused(copy("ta-builder", "ta-other"))).toBe(true);
    expect(await approvalOf("ta-other")).toBeNull();
  });
});
