import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, sql } from "db";
import { storedParentOf } from "../../modules/agents/compose.js";
import type {
  ExtAuthzDecision,
  ExtAuthzGate,
} from "../../modules/approvals/services/ext-authz-gate.js";
import { createWithinParentGate } from "../../modules/approvals/services/within-parent-gate.js";
import {
  createEgressRuleMatchAdapter,
  createPromotionRulesReader,
} from "../../modules/egress-rules/compose.js";
import { createEgressRulesRepository } from "../../modules/egress-rules/infrastructure/egress-rules-repository.js";
import { freshDatabase, type FreshDatabase } from "./fresh-database.js";

// TEST_OVERVIEW: a sub-agent's network reach on a real database: the wrapper of the egress check over the stored parent, the stored rules and the real rule lookup, as the api-server wires them. The egress check it wraps here allows everything, as if the sub-agent's own rules were as wide as rules can be, so every refusal below is the parent's. What only the real lookup shows is how a request the gateway did not open meets a parent's rules that read paths.

const OWNER = "sub-within-parent";
const BUILDER = "builder";
const TESTER = "tester";
const HOST = "api.example.test";

type Request = Parameters<ExtAuthzGate["gateRequest"]>[0];

describe("a sub-agent's network reach on a real database", () => {
  let database: FreshDatabase;
  let connections: ReturnType<typeof createDb>;
  let rules: ReturnType<typeof createEgressRulesRepository>;
  let gate: ExtAuthzGate;
  let n = 0;

  const rule = (
    agentId: string,
    verdict: "allow" | "deny",
    host: string,
    pathPattern = "*",
    method = "*",
  ) =>
    rules.insert({
      id: `rule-${++n}`,
      agentId,
      host,
      method,
      pathPattern,
      verdict,
      decidedBy: OWNER,
      source: "manual",
    });
  const ask = (over: Partial<Request> = {}): Promise<ExtAuthzDecision> =>
    gate.gateRequest({
      agentId: TESTER,
      host: HOST,
      port: 443,
      tls: true,
      method: "GET",
      path: "/v1/items",
      ...over,
    });
  const unopened = { method: "*", path: "*" };
  const refused = (decision: ExtAuthzDecision) =>
    typeof decision === "object" && decision.basis === "parent";

  beforeAll(async () => {
    database = await freshDatabase();
    connections = createDb(database.url, { poolMax: 2 });
    const { db } = connections;
    rules = createEgressRulesRepository(db);
    for (const id of [BUILDER, TESTER])
      await db.execute(
        sql`INSERT INTO control.agents (id, owner_sub, image, cpu_limit, memory_limit) VALUES (${id}, ${OWNER}, 'image', '1', '1Gi')`,
      );
    await db.execute(
      sql`INSERT INTO agent_parents (agent_id, parent_agent_id) VALUES (${TESTER}, ${BUILDER})`,
    );
    gate = createWithinParentGate({
      gate: { gateRequest: async () => "allow" },
      parentOf: storedParentOf(db),
      ruleMatcher: createEgressRuleMatchAdapter(db),
      providerScopes: { covers: async () => false },
      rulesOf: createPromotionRulesReader(db),
      platformAllowedAuthorities: [],
    });
  });

  beforeEach(async () => {
    await rules.deleteForAgent(BUILDER);
    await rules.deleteForAgent(TESTER);
  });

  afterAll(async () => {
    await connections?.sql.end({ timeout: 5 });
    await database?.drop();
  });

  it("the parent itself is not held to anybody", async () => {
    expect(await ask({ agentId: BUILDER })).toBe("allow");
  });

  it("is refused a host only its own rule allows", async () => {
    await rule(TESTER, "allow", HOST);
    expect(refused(await ask())).toBe(true);
    expect(refused(await ask(unopened))).toBe(true);
  });

  it("reaches a host its parent allows whole, opened or not", async () => {
    await rule(BUILDER, "allow", HOST);
    expect(await ask()).toBe("allow");
    expect(await ask(unopened)).toBe("allow");
  });

  it("follows the parent at once when the parent's rule is removed", async () => {
    const stored = await rule(BUILDER, "allow", HOST);
    expect(await ask()).toBe("allow");
    await rules.revoke(stored.id);
    expect(refused(await ask())).toBe(true);
  });

  it("reaches only the paths its parent allows, and nothing unopened", async () => {
    await rule(BUILDER, "allow", HOST, "/v1/*");
    expect(await ask({ path: "/v1/items" })).toBe("allow");
    expect(refused(await ask({ path: "/admin/users" }))).toBe(true);
    expect(refused(await ask(unopened))).toBe(true);
  });

  /* TEST_SCENARIO: the parent allows the host and denies one path on it, so its own gateway opens every request there. The sub-agent's gateway may not, and a request it did not open could be for the denied path: it is refused, where the same request opened passes or not by its path. */
  it("never passes a parent's denied path inside a request nobody opened", async () => {
    await rule(BUILDER, "allow", HOST);
    await rule(BUILDER, "deny", HOST, "/admin/*");
    expect(await ask({ path: "/v1/items" })).toBe("allow");
    expect(refused(await ask({ path: "/admin/users" }))).toBe(true);
    expect(refused(await ask(unopened))).toBe(true);
    expect(refused(await ask({ method: "CONNECT", path: "*" }))).toBe(true);
  });

  it("never passes a parent's denied method inside a request nobody opened", async () => {
    await rule(BUILDER, "allow", HOST);
    await rule(BUILDER, "deny", HOST, "*", "DELETE");
    expect(await ask({ method: "GET" })).toBe("allow");
    expect(refused(await ask({ method: "DELETE" }))).toBe(true);
    expect(refused(await ask(unopened))).toBe(true);
  });

  it("is held to a wildcard rule of the parent as the parent is: one label, no deeper", async () => {
    await rule(BUILDER, "allow", "*.example.test");
    expect(await ask(unopened)).toBe("allow");
    expect(refused(await ask({ host: "a.b.example.test" }))).toBe(true);
    await rule(BUILDER, "deny", "*.example.test", "/admin/*");
    expect(refused(await ask(unopened))).toBe(true);
    expect(await ask({ path: "/v1/items" })).toBe("allow");
  });

  it("is not held back by a path rule of the parent that was removed", async () => {
    await rule(BUILDER, "allow", HOST);
    const reading = await rule(BUILDER, "deny", HOST, "/admin/*");
    expect(refused(await ask(unopened))).toBe(true);
    await rules.revoke(reading.id);
    expect(await ask(unopened)).toBe("allow");
  });

  it("is refused a port the parent's rule does not cover", async () => {
    await rule(BUILDER, "allow", HOST);
    expect(refused(await ask({ port: 8443 }))).toBe(true);
  });
});
