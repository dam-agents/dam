import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "db";
import { createApprovalsRepository } from "../../modules/approvals/infrastructure/approvals-repository.js";
import { createEgressRuleWriterAdapter } from "../../modules/egress-rules/compose.js";
import { createEgressRulesRepository } from "../../modules/egress-rules/infrastructure/egress-rules-repository.js";
import { freshDatabase, type FreshDatabase } from "./fresh-database.js";

// TEST_OVERVIEW: the owner's answer for a sub-agent and its parent, on a real database. Tester is a sub-agent of builder. What only a real server can show: an allow for both writes both rules or neither, whichever of the two holds the opposite rule, and a waiting request or an allow once that names builder is a different one from the same request of tester alone.

const OWNER = "approved-for-both-owner";
const TESTER = "approved-for-both-tester";
const BUILDER = "approved-for-both-builder";
const RULE = {
  host: "api.weather.test",
  method: "GET",
  pathPattern: "/today",
  decidedBy: OWNER,
  source: "inbox" as const,
};

let database: FreshDatabase;
let connections: ReturnType<typeof createDb>;
let rules: ReturnType<typeof createEgressRulesRepository>;
let approvals: ReturnType<typeof createApprovalsRepository>;
let writer: ReturnType<typeof createEgressRuleWriterAdapter>;
let gatewaysTold: string[];

beforeAll(async () => {
  database = await freshDatabase();
  connections = createDb(database.url, { poolMax: 4 });
  rules = createEgressRulesRepository(connections.db);
  approvals = createApprovalsRepository(connections.db);
  writer = createEgressRuleWriterAdapter(connections.db, {
    set: async (agentId, hosts) =>
      void gatewaysTold.push(`${agentId}: ${hosts.join(",")}`),
  });
});

beforeEach(async () => {
  gatewaysTold = [];
  for (const agentId of [TESTER, BUILDER]) {
    await rules.deleteForAgent(agentId);
    await approvals.deleteForAgent(agentId);
  }
});

afterAll(async () => {
  await connections?.sql.end({ timeout: 5 });
  await database?.drop();
});

const held = async (agentId: string) =>
  (await rules.listForAgent(agentId)).map(
    ({ verdict, host, method, pathPattern }) =>
      `${verdict} ${method} ${host}${pathPattern}`,
  );
const put = (agentId: string, verdict: "allow" | "deny") =>
  rules.insert({ id: randomUUID(), agentId, ...RULE, verdict });

describe("an allow for a sub-agent and its parent", () => {
  it("writes the rule on both, and tells both gateways", async () => {
    const outcome = await writer.insertForEach([TESTER, BUILDER], {
      ...RULE,
      verdict: "allow",
    });
    expect(outcome).toMatchObject({
      kind: "written",
      rules: [{ kind: "inserted" }, { kind: "inserted" }],
    });
    expect(await held(TESTER)).toEqual(["allow GET api.weather.test/today"]);
    expect(await held(BUILDER)).toEqual(["allow GET api.weather.test/today"]);
    expect(gatewaysTold).toEqual([
      `${TESTER}: api.weather.test`,
      `${BUILDER}: api.weather.test`,
    ]);
  });

  it.each([
    ["the parent", BUILDER, TESTER],
    ["the sub-agent", TESTER, BUILDER],
  ])(
    "writes neither when %s holds the opposite rule",
    async (_name, denied, other) => {
      await put(denied, "deny");
      expect(
        await writer.insertForEach([TESTER, BUILDER], {
          ...RULE,
          verdict: "allow",
        }),
      ).toMatchObject({
        kind: "verdict-clash",
        agentId: denied,
        existing: { verdict: "deny" },
      });
      expect(await held(denied)).toEqual(["deny GET api.weather.test/today"]);
      expect(await held(other)).toEqual([]);
      expect(gatewaysTold).toEqual([]);
    },
  );

  it("writes the parent's when the sub-agent already holds its own", async () => {
    await put(TESTER, "allow");
    expect(
      await writer.insertForEach([TESTER, BUILDER], {
        ...RULE,
        verdict: "allow",
      }),
    ).toMatchObject({
      kind: "written",
      rules: [{ kind: "duplicate" }, { kind: "inserted" }],
    });
    expect(await held(BUILDER)).toEqual(["allow GET api.weather.test/today"]);
  });
});

describe("a request that names a parent, against the same request alone", () => {
  const request = { host: RULE.host, method: RULE.method, path: "/today" };
  const file = async (parentAgentId: string | null) => {
    const id = randomUUID();
    await approvals.insertPending({
      id,
      type: "ext_authz",
      agentId: TESTER,
      ownerSub: OWNER,
      sessionId: null,
      payload: {
        kind: "ext_authz",
        ...request,
        ...(parentAgentId === null ? {} : { parentAgentId }),
      },
      expiresAt: new Date(Date.now() + 60_000),
    });
    return id;
  };
  const waiting = async (parentAgentId: string | null) =>
    (
      await approvals.findActivePendingExtAuthz({
        agentId: TESTER,
        ...request,
        port: undefined,
        parentAgentId,
      })
    )?.id;
  const spend = (parentAgentId: string | null) =>
    approvals.consumeAllowOnce({
      agentId: TESTER,
      answeredSince: new Date(Date.now() - 60_000),
      shape: { type: "ext_authz", ...request, port: undefined, parentAgentId },
    });

  it("joins only the waiting request that asks for the same Agents", async () => {
    const alone = await file(null);
    expect(await waiting(BUILDER)).toBeUndefined();
    const both = await file(BUILDER);
    expect(await waiting(BUILDER)).toBe(both);
    expect(await waiting(null)).toBe(alone);
  });

  it("never spends an allow once for the sub-agent alone as one for both", async () => {
    const alone = await file(null);
    await approvals.resolvePending(alone, "allow_once", OWNER);
    expect(await spend(BUILDER)).toBeNull();
    expect(await spend(null)).toBe(alone);

    const both = await file(BUILDER);
    await approvals.resolvePending(both, "allow_once", OWNER);
    expect(await spend(null)).toBeNull();
    expect(await spend(BUILDER)).toBe(both);
    expect(await spend(BUILDER)).toBeNull();
  });
});
