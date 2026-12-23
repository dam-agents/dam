// TEST_OVERVIEW: the bound that keeps a sub-agent's network reach within its parent's, against fakes. Builder is the parent and tester its sub-agent. The scenarios pin that an Agent with no parent has no such bound, that only the parent's own access lets a sub-agent's request through, and that a request the gateway did not open passes only where the parent allows the whole host. When the bound is asked, and that it is asked again after the egress check allows, is the suite of `withinBounds`.
import { describe, expect, it } from "vitest";

import { PLATFORM_REFUSAL_HEADER } from "api-server-api";
import { parentRulesBound } from "../../modules/approvals/services/parent-rules-bound.js";
import type { GateRequest } from "../../modules/approvals/services/request-bounds.js";

const BUILDER = "builder";
const TESTER = "tester";
const HOST = "api.example.test";

interface Rule {
  host: string;
  method: string;
  pathPattern: string;
  verdict: "allow" | "deny";
}

const request = (over: Partial<GateRequest> = {}): GateRequest => ({
  agentId: TESTER,
  host: HOST,
  port: 443,
  tls: true,
  method: "GET",
  path: "/v1/items",
  ...over,
});
const unread = (over: Partial<GateRequest> = {}): GateRequest =>
  request({ method: "*", path: "*", ...over });

const allow = (host: string, pathPattern = "*", method = "*"): Rule => ({
  host,
  method,
  pathPattern,
  verdict: "allow",
});
const deny = (host: string, pathPattern = "*", method = "*"): Rule => ({
  ...allow(host, pathPattern, method),
  verdict: "deny",
});

/* UNIT_BOUNDARY_DESCRIPTION: a small stand-in for the stored rules: the most specific rule that speaks for the request wins, and a pattern matches a path by its prefix before `*`. The database suite runs the same bound over the real lookup. */
function world(input: {
  rules?: Record<string, Rule[]>;
  parents?: Record<string, string>;
  providerHosts?: Record<string, string[]>;
  platform?: string[];
}) {
  const rules = input.rules ?? {};
  const parentRead: string[] = [];
  const speaks = (rule: Rule, r: { host: string; path: string }) =>
    (rule.host === r.host || rule.host === "*") &&
    (rule.pathPattern === "*"
      ? true
      : r.path.startsWith(rule.pathPattern.replace(/\*$/, "")));
  const bound = parentRulesBound({
    parentOf: async (agentId) =>
      (input.parents ?? { [TESTER]: BUILDER })[agentId] ?? null,
    ruleMatcher: {
      match: async (agentId, host, _port, _tls, method, path) => {
        parentRead.push(agentId);
        const found = (rules[agentId] ?? [])
          .filter((rule) => rule.method === "*" || rule.method === method)
          .filter((rule) => speaks(rule, { host, path }))
          .sort((a, b) => b.pathPattern.length - a.pathPattern.length)[0];
        return found
          ? {
              verdict: found.verdict,
              rule: {
                host: found.host,
                method: found.method,
                pathPattern: found.pathPattern,
              },
            }
          : null;
      },
    },
    providerScopes: {
      covers: async (agentId, r) =>
        (input.providerHosts?.[agentId] ?? []).includes(r.host),
    },
    rulesOf: async (agentId) => rules[agentId] ?? [],
    platformAllowedAuthorities: input.platform ?? [],
  });
  return { bound, parentRead };
}

const BEYOND_PARENT = {
  basis: "parent",
  reason: "beyond-parent",
  detail: { parent: BUILDER },
};

describe("an Agent with no parent", () => {
  it("has no such bound, and nobody's rules are read for it", async () => {
    const w = world({ parents: {} });
    expect(await w.bound(request({ agentId: BUILDER }))).toBeNull();
    expect(w.parentRead).toEqual([]);
  });
});

describe("a sub-agent whose parent's rules let the request through", () => {
  it("stays within the bound", async () => {
    const w = world({ rules: { [BUILDER]: [allow(HOST)] } });
    expect(await w.bound(request())).toBeNull();
    expect(w.parentRead).toEqual([BUILDER]);
  });

  it("reads the host as the gateway compares it, whatever its letter case", async () => {
    const w = world({ rules: { [BUILDER]: [allow(HOST)] } });
    expect(await w.bound(request({ host: "API.Example.Test" }))).toBeNull();
  });
});

describe("a sub-agent whose parent's rules do not let the request through", () => {
  it("is outside the bound, whatever its own rules allow", async () => {
    const w = world({ rules: { [TESTER]: [allow(HOST)] } });
    expect(await w.bound(request())).toMatchObject(BEYOND_PARENT);
  });

  it("is outside the bound when the parent's rule denies the host", async () => {
    const w = world({
      rules: { [BUILDER]: [deny(HOST)], [TESTER]: [allow(HOST)] },
    });
    expect(await w.bound(request())).toMatchObject(BEYOND_PARENT);
  });

  it("is outside the bound on the path the parent denies, and within it beside", async () => {
    const w = world({
      rules: { [BUILDER]: [allow(HOST), deny(HOST, "/admin/*")] },
    });
    expect(await w.bound(request({ path: "/admin/users" }))).toMatchObject(
      BEYOND_PARENT,
    );
    expect(await w.bound(request({ path: "/v1/items" }))).toBeNull();
  });

  it("is told in the gateway's own words, with the host and without the parent's id", async () => {
    const outside = await world({}).bound(request());
    expect(outside?.response).toMatchObject({
      status: 403,
      headers: { [PLATFORM_REFUSAL_HEADER]: "egress" },
    });
    expect(outside?.response.body).toContain(HOST);
    expect(outside?.response.body).toContain("the owner allows");
    expect(outside?.response.body).not.toContain(BUILDER);
  });
});

describe("what passes with no rule of the parent", () => {
  it("an address of the platform itself", async () => {
    const w = world({ platform: ["store.platform.test:9000"] });
    expect(
      await w.bound(request({ host: "store.platform.test", port: 9000 })),
    ).toBeNull();
  });

  it("a host of a model provider the parent holds, over the parent's own deny rule as for the parent itself", async () => {
    const w = world({
      rules: { [BUILDER]: [deny(HOST)] },
      providerHosts: { [BUILDER]: [HOST] },
    });
    expect(await w.bound(request())).toBeNull();
  });

  it("but never a provider only the sub-agent is said to hold", async () => {
    const w = world({ providerHosts: { [TESTER]: [HOST] } });
    expect(await w.bound(request())).toMatchObject(BEYOND_PARENT);
  });
});

describe("a request the gateway did not open", () => {
  it("passes where the parent allows the whole host", async () => {
    const w = world({ rules: { [BUILDER]: [allow(HOST)] } });
    expect(await w.bound(unread())).toBeNull();
  });

  it.each([
    ["a path the parent denies", deny(HOST, "/admin/*")],
    ["a method the parent denies", deny(HOST, "*", "DELETE")],
    [
      "a path rule on the wildcard that covers the host",
      deny("*.example.test", "/admin/*"),
    ],
    ["a path rule on every host", deny("*", "/admin/*")],
  ])(
    "is outside the bound where the parent reads requests to the host: %s",
    async (_name, reading) => {
      const w = world({ rules: { [BUILDER]: [allow(HOST), reading] } });
      expect(await w.bound(unread())).toMatchObject(BEYOND_PARENT);
    },
  );

  it("is outside the bound for a CONNECT too, whose path the gateway did not read", async () => {
    const w = world({
      rules: { [BUILDER]: [allow(HOST), deny(HOST, "/admin/*")] },
    });
    expect(await w.bound(unread({ method: "CONNECT" }))).toMatchObject(
      BEYOND_PARENT,
    );
  });

  it("passes when the parent reads requests only to another host", async () => {
    const w = world({
      rules: {
        [BUILDER]: [allow(HOST), deny("other.example.test", "/admin/*")],
      },
    });
    expect(await w.bound(unread())).toBeNull();
  });

  it("passes to a provider the parent holds, whose whole scope the parent reaches", async () => {
    const w = world({
      rules: { [BUILDER]: [deny(HOST, "/admin/*")] },
      providerHosts: { [BUILDER]: [HOST] },
    });
    expect(await w.bound(unread())).toBeNull();
  });
});

describe("a parent that cannot be read", () => {
  const away = async () => {
    throw new Error("database is away");
  };
  const reads = {
    parentOf: async () => BUILDER,
    ruleMatcher: { match: async () => null },
    providerScopes: { covers: async () => true },
    rulesOf: async () => [],
    platformAllowedAuthorities: [],
  };

  it.each([
    ["its record", { parentOf: away }],
    ["its rules", { ruleMatcher: { match: away } }],
  ])(
    "fails, which the gateway answers as a denial: %s",
    async (_name, failing) => {
      await expect(
        parentRulesBound({ ...reads, ...failing })(request()),
      ).rejects.toThrow("database is away");
    },
  );
});
