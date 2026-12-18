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

const lookup = (
  db: Db,
  restricted: boolean,
  opens: (connectionId: string, host: string) => boolean = () => false,
) =>
  createEgressRuleMatchAdapter(db, {
    isRestricted: async () => restricted,
    insideHosts: INSIDE,
    connectionOpens: async () => opens,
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

  // TEST_SCENARIO: a Connection's rule allows its host only where the Connection opens that host for a Restricted Agent; any other host of the Connection is answered as the network decides, here as outside.
  it("reads a Connection's rule only for a host the Connection opens", async () => {
    const rule = {
      ...storedRule("allow", "connection:c1"),
      host: "pastebin.com",
    };
    const ask = (opens: boolean) =>
      lookup(
        fakeDb([rule]).db,
        true,
        (id, host) => opens && id === "c1" && host === "pastebin.com",
      ).match("vault", "pastebin.com", 443, true, "GET", "/");
    await expect(ask(true)).resolves.toMatchObject({ verdict: "allow" });
    await expect(ask(false)).resolves.toMatchObject({ outside: true });
  });
});
