import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, sql } from "db";
import { storedParentOf } from "../../modules/agents/compose.js";
import { parentRulesBound } from "../../modules/approvals/services/parent-rules-bound.js";
import type {
  GateRequest,
  RequestBounds,
} from "../../modules/approvals/services/request-bounds.js";
import {
  createEgressRuleMatchAdapter,
  createPromotionRulesReader,
} from "../../modules/egress-rules/compose.js";
import { createEgressRulesRepository } from "../../modules/egress-rules/infrastructure/egress-rules-repository.js";
import { freshDatabase, type FreshDatabase } from "./fresh-database.js";

// TEST_OVERVIEW: a sub-agent's network reach on a real database: the bound over the stored parent, the stored rules and the real rule lookup, as the api-server wires them. It never reads the sub-agent's own rules, so every answer below is the parent's: the request passes, the owner is asked for the parent too, or it is refused whatever anybody answers. What only the real lookup shows is how a request the gateway did not open meets a parent's rules that read paths.

const OWNER = "sub-within-parent";
const BUILDER = "builder";
const TESTER = "tester";
const HOST = "api.example.test";

describe("a sub-agent's network reach on a real database", () => {
  let database: FreshDatabase;
  let connections: ReturnType<typeof createDb>;
  let rules: ReturnType<typeof createEgressRulesRepository>;
  let bound: RequestBounds["parent"];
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
  const ask = async (
    over: Partial<GateRequest> = {},
  ): Promise<"passes" | "asks" | "refused"> => {
    const { kind } = await bound({
      agentId: TESTER,
      host: HOST,
      port: 443,
      tls: true,
      method: "GET",
      path: "/v1/items",
      ...over,
    });
    return ({ within: "passes", asks: "asks", outside: "refused" } as const)[
      kind
    ];
  };
  const unopened = { method: "*", path: "*" };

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
    bound = parentRulesBound({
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
    expect(await ask({ agentId: BUILDER })).toBe("passes");
  });

  it("asks for the parent on a host only its own rule allows", async () => {
    await rule(TESTER, "allow", HOST);
    expect(await ask()).toBe("asks");
    expect(await ask(unopened)).toBe("asks");
  });

  it("reaches a host its parent allows whole, opened or not", async () => {
    await rule(BUILDER, "allow", HOST);
    expect(await ask()).toBe("passes");
    expect(await ask(unopened)).toBe("passes");
  });

  it("follows the parent at once when the parent's rule is removed", async () => {
    const stored = await rule(BUILDER, "allow", HOST);
    expect(await ask()).toBe("passes");
    await rules.revoke(stored.id);
    expect(await ask()).toBe("asks");
    await rule(BUILDER, "deny", HOST);
    expect(await ask()).toBe("refused");
  });

  it("reaches only the paths its parent allows, and nothing unopened", async () => {
    await rule(BUILDER, "allow", HOST, "/v1/*");
    expect(await ask({ path: "/v1/items" })).toBe("passes");
    expect(await ask({ path: "/admin/users" })).toBe("asks");
    expect(await ask(unopened)).toBe("refused");
  });

  /* TEST_SCENARIO: the parent allows the host and denies one path on it, so its own gateway opens every request there. The sub-agent's gateway may not, and a request it did not open could be for the denied path: it is refused, where the same request opened passes or not by its path. */
  it("never passes a parent's denied path inside a request nobody opened", async () => {
    await rule(BUILDER, "allow", HOST);
    await rule(BUILDER, "deny", HOST, "/admin/*");
    expect(await ask({ path: "/v1/items" })).toBe("passes");
    expect(await ask({ path: "/admin/users" })).toBe("refused");
    expect(await ask(unopened)).toBe("refused");
    expect(await ask({ method: "CONNECT", path: "*" })).toBe("refused");
  });

  it("never passes a parent's denied method inside a request nobody opened", async () => {
    await rule(BUILDER, "allow", HOST);
    await rule(BUILDER, "deny", HOST, "*", "DELETE");
    expect(await ask({ method: "GET" })).toBe("passes");
    expect(await ask({ method: "DELETE" })).toBe("refused");
    expect(await ask(unopened)).toBe("refused");
  });

  it("is held to a wildcard rule of the parent as the parent is: one label, no deeper", async () => {
    await rule(BUILDER, "allow", "*.example.test");
    expect(await ask(unopened)).toBe("passes");
    expect(await ask({ host: "a.b.example.test" })).toBe("asks");
    await rule(BUILDER, "deny", "*.example.test", "/admin/*");
    expect(await ask(unopened)).toBe("refused");
    expect(await ask({ path: "/v1/items" })).toBe("passes");
  });

  it("is not held back by a path rule of the parent that was removed", async () => {
    await rule(BUILDER, "allow", HOST);
    const reading = await rule(BUILDER, "deny", HOST, "/admin/*");
    expect(await ask(unopened)).toBe("refused");
    await rules.revoke(reading.id);
    expect(await ask(unopened)).toBe("passes");
  });

  it("asks for a port the parent's rule does not cover", async () => {
    await rule(BUILDER, "allow", HOST);
    expect(await ask({ port: 8443 })).toBe("asks");
  });
});
