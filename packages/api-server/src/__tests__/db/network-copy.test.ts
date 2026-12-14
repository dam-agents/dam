import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "db";
import {
  createEgressRuleMatchAdapter,
  createHostCopyAdapter,
} from "../../modules/egress-rules/compose.js";
import { createEgressRulesRepository } from "../../modules/egress-rules/infrastructure/egress-rules-repository.js";
import { freshDatabase, type FreshDatabase } from "./fresh-database.js";

// TEST_OVERVIEW: a copy of a parent's network rules for one host, on a real database, read back through the real gate query. The unit suite proves the copy against an in-memory copy of the gate's order; what only a real server can show is that the gate's own SQL agrees. After a copy, the sub-agent's gate lets through a request to the named host exactly when the parent's does, and nothing for any other host. A sub-agent that held rules before lets through nothing its parent's rules and its own earlier rules did not. A refused copy writes no row, a copy repeated writes nothing more, and two copies at once write each rule once.

const PARENT = "network-copy-check-parent";
const SUB = "network-copy-check-sub";
const ACTING = "network-copy-check-acting";
const HOST = "api.weather.test";

interface Rule {
  host: string;
  port?: number;
  method?: string;
  pathPattern?: string;
  verdict: "allow" | "deny";
}

let database: FreshDatabase;
let connections: ReturnType<typeof createDb>;
let copyHost: ReturnType<typeof createHostCopyAdapter>;
let repo: ReturnType<typeof createEgressRulesRepository>;
let gate: ReturnType<typeof createEgressRuleMatchAdapter>;

beforeAll(async () => {
  database = await freshDatabase();
  connections = createDb(database.url, { poolMax: 4 });
  copyHost = createHostCopyAdapter(connections.db);
  repo = createEgressRulesRepository(connections.db);
  gate = createEgressRuleMatchAdapter(connections.db);
});

afterAll(async () => {
  await connections?.sql.end({ timeout: 5 });
  await database?.drop();
});

async function put(agentId: string, rules: readonly Rule[]): Promise<void> {
  for (const rule of rules)
    await repo.insert({
      id: randomUUID(),
      agentId,
      host: rule.host,
      ...(rule.port !== undefined ? { port: rule.port } : {}),
      method: rule.method ?? "*",
      pathPattern: rule.pathPattern ?? "*",
      verdict: rule.verdict,
      decidedBy: "owner",
      source: "manual",
    });
}

async function reset(parent: readonly Rule[], sub: readonly Rule[]) {
  await repo.deleteForAgent(PARENT);
  await repo.deleteForAgent(SUB);
  await put(PARENT, parent);
  await put(SUB, sub);
}

const rows = async (agentId: string): Promise<string> =>
  (await repo.listForAgent(agentId))
    .map(
      (r) =>
        `${r.verdict} ${r.source} ${r.host}:${r.port ?? "-"} ${r.method} ${r.pathPattern} by ${r.decidedBy}`,
    )
    .sort()
    .join("; ");

const copy = (host = HOST) =>
  copyHost({ parentId: PARENT, agentId: SUB, host, decidedBy: ACTING });

/* TEST_SCENARIO: every request the checks put to the gate: hosts the named host, a sibling under its wildcard, and another host; ports the passthrough one, plain HTTP and another; methods and paths that differ in letter case. */
const REQUESTS = ["api.weather.test", "x.weather.test", "api.news.test"]
  .flatMap((host) =>
    [
      { port: 443, tls: true },
      { port: 80, tls: false },
      { port: 8443, tls: true },
    ].map((at) => ({ host, ...at })),
  )
  .flatMap((at) => ["GET", "DELETE"].map((method) => ({ ...at, method })))
  .flatMap((at) =>
    ["/", "/v1/forecast", "/V1/forecast", "/admin"].map((path) => ({
      ...at,
      path,
    })),
  );

type Request = (typeof REQUESTS)[number];
const label = (r: Request) =>
  `${r.method} ${r.tls ? "https" : "http"}://${r.host}:${r.port}${r.path}`;

async function allowed(agentId: string): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  for (const r of REQUESTS) {
    const match = await gate.match(
      agentId,
      r.host,
      r.port,
      r.tls,
      r.method,
      r.path,
    );
    out.set(label(r), match?.verdict === "allow");
  }
  return out;
}

/* TEST_SCENARIO: the parent's rules mix an exact host, its wildcard, every host and another host, each verdict, a port and path patterns. */
const PARENT_RULES: Rule[] = [
  { host: HOST, verdict: "allow" },
  { host: HOST, method: "DELETE", pathPattern: "/v1/*", verdict: "deny" },
  {
    host: "API.weather.test",
    port: 8443,
    method: "GET",
    pathPattern: "/v1/*",
    verdict: "allow",
  },
  {
    host: "*.weather.test",
    method: "GET",
    pathPattern: "/admin",
    verdict: "deny",
  },
  { host: "*", method: "GET", verdict: "allow" },
  { host: "api.news.test", verdict: "allow" },
];

describe("a copy onto a sub-agent with no rules", () => {
  let parent: Map<string, boolean>;
  let sub: Map<string, boolean>;

  beforeAll(async () => {
    await reset(PARENT_RULES, []);
  });

  it("a copy writes every rule of the parent for exactly the named host, the deny first, as inherited and by the principal that copied them", async () => {
    const first = await copy();
    expect(first.copy.ok).toBe(true);
    expect(first.written.map((r) => r.verdict)).toEqual([
      "deny",
      "allow",
      "allow",
    ]);
    expect(await rows(SUB)).toBe(
      [
        `allow inherited API.weather.test:8443 GET /v1/* by ${ACTING}`,
        `allow inherited ${HOST}:- * * by ${ACTING}`,
        `deny inherited ${HOST}:- DELETE /v1/* by ${ACTING}`,
      ].join("; "),
    );
    parent = await allowed(PARENT);
    sub = await allowed(SUB);
  });

  it("the real gate lets a request to the named host through for the sub-agent exactly when it does for the parent", () => {
    const differs = REQUESTS.filter(
      (r) => r.host === HOST && parent.get(label(r)) !== sub.get(label(r)),
    ).map(label);
    expect(differs).toEqual([]);
  });

  it("the real gate lets the sub-agent through to no other host", () => {
    const elsewhere = REQUESTS.filter(
      (r) => r.host !== HOST && sub.get(label(r)),
    ).map(label);
    expect(elsewhere).toEqual([]);
  });

  it("a copy repeated writes nothing more", async () => {
    const again = await copy();
    expect(again.copy.ok).toBe(true);
    expect(again.written).toHaveLength(0);
  });
});

/* TEST_SCENARIO: the sub-agent held allows of its own before, for the named host, a sibling under its wildcard, and a path the parent does not allow */
it("on a sub-agent with rules of its own, the copy lets through nothing neither its parent nor it let through before", async () => {
  const own: Rule[] = [
    { host: HOST, method: "GET", pathPattern: "/admin", verdict: "allow" },
    { host: "x.weather.test", verdict: "allow" },
  ];
  await reset(PARENT_RULES, own);
  const parent = await allowed(PARENT);
  const before = await allowed(SUB);
  const mixed = await copy();
  const after = await allowed(SUB);
  const wider = REQUESTS.filter(
    (r) =>
      after.get(label(r)) && !parent.get(label(r)) && !before.get(label(r)),
  ).map(label);
  expect(mixed.copy.ok, "refused").toBe(true);
  expect(wider).toEqual([]);
});

describe("a refused copy", () => {
  for (const [name, subRules] of [
    [
      "a deny of the sub-agent for a wildcard that covers the host",
      [{ host: "*.weather.test", method: "GET", verdict: "deny" }],
    ],
    [
      "a deny of the sub-agent for the host",
      [{ host: HOST, method: "PUT", pathPattern: "/x", verdict: "deny" }],
    ],
    [
      "a rule of the sub-agent with a copied rule's match key and the other verdict",
      [
        {
          host: HOST,
          method: "DELETE",
          pathPattern: "/v1/*",
          verdict: "allow",
        },
      ],
    ],
  ] as const) {
    it(`${name} refuses the copy, and no row is written`, async () => {
      await reset(PARENT_RULES, subRules);
      const held = await rows(SUB);
      const refused = await copy();
      expect(refused.copy.ok).toBe(false);
      expect(refused.written).toHaveLength(0);
      expect(await rows(SUB)).toBe(held);
    });
  }

  it("a wildcard host and a host the parent has no rule for are refused, and no row is written", async () => {
    await reset(PARENT_RULES, []);
    const wildcard = await copy("*.weather.test");
    const none = await copy("api.nothing.test");
    expect(wildcard.copy.ok).toBe(false);
    expect(none.copy.ok).toBe(false);
    expect(await rows(SUB)).toBe("");
  });
});

it("two copies at once write each rule once", async () => {
  await reset(PARENT_RULES, []);
  const both = await Promise.all([copy(), copy()]);
  expect(both.map((b) => b.copy.ok)).toEqual([true, true]);
  expect(both[0].written.length + both[1].written.length).toBe(3);
  expect(await repo.listForAgent(SUB), await rows(SUB)).toHaveLength(3);
});
