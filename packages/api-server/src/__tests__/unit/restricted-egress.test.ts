// TEST_OVERVIEW: what the egress gate's rule lookup answers for a Restricted Agent. Only a deny rule, a rule a Connection gives and the platform's own Environments rule speak from the store; a host on the install's list of hosts inside the organization is allowed on its default port; every other host is answered as outside, whatever allow rule is stored. An Agent that is not restricted is looked up as before.
import { describe, expect, it } from "vitest";
import { createDb, type Db } from "db";

import { createEgressRuleMatchAdapter } from "../../modules/egress-rules/compose.js";
import { insideHostFor } from "../../modules/egress-rules/domain/inside-hosts.js";

type Dialect = { sqlToQuery: (q: never) => { sql: string; params: unknown[] } };

function fakeDb(rows: unknown[] = []): { db: Db; statements: () => string[] } {
  const probe = createDb("postgresql://unused:unused@127.0.0.1:1/unused");
  const dialect = (probe.db as unknown as { dialect: Dialect }).dialect;
  void probe.sql.end({ timeout: 0 });
  const statements: string[] = [];
  const db = {
    execute: (query: unknown) => {
      statements.push(dialect.sqlToQuery(query as never).sql);
      return Promise.resolve(rows);
    },
  } as unknown as Db;
  return { db, statements: () => statements };
}

const INSIDE = ["wiki.corp.example", "*.git.corp.example", "*"];
const RESTRICTED_FILTER =
  "verdict = 'deny' OR source LIKE 'connection:%' OR source = $";

const lookup = (db: Db, restricted: boolean) =>
  createEgressRuleMatchAdapter(db, {
    isRestricted: async () => restricted,
    insideHosts: INSIDE,
  });

const storedRule = (verdict: "allow" | "deny", source: string) => ({
  id: "r1",
  agentId: "vault",
  host: "wiki.corp.example",
  port: null,
  method: "*",
  pathPattern: "*",
  verdict,
  decidedBy: "ada",
  decidedAt: new Date(0),
  status: "active",
  source,
});

describe("the hosts inside the organization", () => {
  // TEST_SCENARIO: an entry speaks for its own host and a `*.parent` entry for the hosts one label below it, in any letter case, as a stored rule's host does. A bare `*` in the list makes nothing inside, so no entry opens every host.
  it("match a host by name or by a parent wildcard, never by a bare star", () => {
    expect(insideHostFor(INSIDE, "Wiki.Corp.Example")).toBe(
      "wiki.corp.example",
    );
    expect(insideHostFor(INSIDE, "a.git.corp.example")).toBe(
      "*.git.corp.example",
    );
    expect(insideHostFor(INSIDE, "git.corp.example")).toBeNull();
    expect(insideHostFor(INSIDE, "pastebin.com")).toBeNull();
    expect(insideHostFor(["*"], "pastebin.com")).toBeNull();
  });
});

describe("the rule lookup for a Restricted Agent", () => {
  // TEST_SCENARIO: a stored allow rule opens nothing on a Restricted Agent: the store is asked only for deny rules, rules a Connection gives and the platform's Environments rule, so an allowance that reached it by any path is never read.
  it("reads only deny rules and Connection rules from the store", async () => {
    const restricted = fakeDb();
    await lookup(restricted.db, true).match(
      "vault",
      "pastebin.com",
      443,
      true,
      "POST",
      "/",
    );
    expect(restricted.statements()[0]).toContain(RESTRICTED_FILTER);

    const ordinary = fakeDb();
    await lookup(ordinary.db, false).match(
      "helper",
      "pastebin.com",
      443,
      true,
      "POST",
      "/",
    );
    expect(ordinary.statements()[0]).not.toContain(RESTRICTED_FILTER);
  });

  // TEST_SCENARIO: with no rule that speaks, a host inside the organization is allowed and any other host is answered as outside, which the gate refuses with its own sentence. An Agent that is not restricted gets no answer for the same request, so the gate holds it for its owner as before.
  it("allows an inside host and answers any other host as outside", async () => {
    const { db } = fakeDb();
    await expect(
      lookup(db, true).match(
        "vault",
        "wiki.corp.example",
        443,
        true,
        "GET",
        "/",
      ),
    ).resolves.toEqual({
      verdict: "allow",
      rule: { host: "wiki.corp.example", method: "*", pathPattern: "*" },
    });
    await expect(
      lookup(db, true).match("vault", "pastebin.com", 443, true, "POST", "/"),
    ).resolves.toEqual({
      verdict: "deny",
      rule: { host: "pastebin.com", method: "*", pathPattern: "*" },
      outside: true,
    });
    await expect(
      lookup(db, false).match("helper", "pastebin.com", 443, true, "POST", "/"),
    ).resolves.toBeNull();
  });

  // TEST_SCENARIO: an inside host is allowed on the default port of its scheme only, as a stored rule without a port is, so the list never opens another service on the same machine.
  it("keeps an inside host to its default port", async () => {
    const { db } = fakeDb();
    await expect(
      lookup(db, true).match(
        "vault",
        "wiki.corp.example",
        8443,
        true,
        "GET",
        "/",
      ),
    ).resolves.toMatchObject({ outside: true });
  });

  // TEST_SCENARIO: the owner's deny rule wins over the inside list, so the owner closes an inside host for one Restricted Agent, and it is answered as that rule and not as outside.
  it("lets a deny rule refuse an inside host", async () => {
    const { db } = fakeDb([storedRule("deny", "manual")]);
    await expect(
      lookup(db, true).match(
        "vault",
        "wiki.corp.example",
        443,
        true,
        "GET",
        "/",
      ),
    ).resolves.toEqual({
      verdict: "deny",
      rule: { host: "wiki.corp.example", method: "*", pathPattern: "*" },
    });
  });
});
