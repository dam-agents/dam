// TEST_OVERVIEW: the wrapper that keeps a sub-agent's network reach within its parent's, against fakes. Builder is the parent and tester its sub-agent; the egress check it wraps is a fake that answers what each scenario says. The scenarios pin that an Agent with no parent is untouched, that the wrapper only ever turns an allow into a refusal, that the parent is asked before the check and again after it allows, and that a request the gateway did not open passes only where the parent allows the whole host.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { PLATFORM_REFUSAL_HEADER } from "api-server-api";
import type {
  ExtAuthzDecision,
  ExtAuthzGate,
} from "../../modules/approvals/services/ext-authz-gate.js";
import { createWithinParentGate } from "../../modules/approvals/services/within-parent-gate.js";

const BUILDER = "builder";
const TESTER = "tester";
const HOST = "api.example.test";

type Request = Parameters<ExtAuthzGate["gateRequest"]>[0];
interface Rule {
  host: string;
  method: string;
  pathPattern: string;
  verdict: "allow" | "deny";
}

const request = (over: Partial<Request> = {}): Request => ({
  agentId: TESTER,
  host: HOST,
  port: 443,
  tls: true,
  method: "GET",
  path: "/v1/items",
  ...over,
});
const unread = (over: Partial<Request> = {}): Request =>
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

/* UNIT_BOUNDARY_DESCRIPTION: a small stand-in for the stored rules: the most specific rule that speaks for the request wins, and a pattern matches a path by its prefix before `*`. The database suite runs the same wrapper over the real lookup. */
function world(input: {
  rules?: Record<string, Rule[]>;
  parents?: Record<string, string>;
  providerHosts?: Record<string, string[]>;
  platform?: string[];
  check?: (request: Request) => Promise<ExtAuthzDecision> | ExtAuthzDecision;
}) {
  const rules = input.rules ?? {};
  const asked: Request[] = [];
  const parentRead: string[] = [];
  const speaks = (rule: Rule, r: { host: string; path: string }) =>
    (rule.host === r.host || rule.host === "*") &&
    (rule.pathPattern === "*"
      ? true
      : r.path.startsWith(rule.pathPattern.replace(/\*$/, "")));
  const gate = createWithinParentGate({
    gate: {
      gateRequest: async (r) => {
        asked.push(r);
        return (await input.check?.(r)) ?? "allow";
      },
    },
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
  return { gate, rules, asked, parentRead };
}

const refusedByParent = (decision: ExtAuthzDecision) =>
  typeof decision === "object" && decision.basis === "parent";

describe("an Agent with no parent", () => {
  it("gets the egress check's answer, and nobody's rules are read for it", async () => {
    const w = world({ parents: {}, check: () => "deny" });
    expect(await w.gate.gateRequest(request({ agentId: BUILDER }))).toBe(
      "deny",
    );
    expect(w.asked).toHaveLength(1);
    expect(w.parentRead).toEqual([]);
  });
});

describe("a sub-agent whose parent's rules let the request through", () => {
  it.each<ExtAuthzDecision>([
    "allow",
    "deny",
    {
      verdict: "refuse",
      basis: "rule",
      response: { status: 403, headers: {}, body: "its own rule" },
    },
  ])("gets the egress check's own answer: %j", async (answer) => {
    const w = world({
      rules: { [BUILDER]: [allow(HOST)] },
      check: () => answer,
    });
    expect(await w.gate.gateRequest(request())).toEqual(answer);
  });

  it("reads the host as the gateway compares it, whatever its letter case", async () => {
    const w = world({ rules: { [BUILDER]: [allow(HOST)] } });
    expect(
      await w.gate.gateRequest(request({ host: "API.Example.Test" })),
    ).toBe("allow");
  });
});

describe("a sub-agent whose parent's rules do not let the request through", () => {
  it("is refused before the egress check, so nobody is asked to approve it", async () => {
    const w = world({ rules: { [TESTER]: [allow(HOST)] } });
    const decision = await w.gate.gateRequest(request());
    expect(refusedByParent(decision)).toBe(true);
    expect(w.asked).toEqual([]);
  });

  it("is refused when the parent's rule denies the host", async () => {
    const w = world({
      rules: { [BUILDER]: [deny(HOST)], [TESTER]: [allow(HOST)] },
    });
    expect(refusedByParent(await w.gate.gateRequest(request()))).toBe(true);
  });

  it("is refused on the path the parent denies, and passes beside it", async () => {
    const w = world({
      rules: { [BUILDER]: [allow(HOST), deny(HOST, "/admin/*")] },
    });
    expect(
      refusedByParent(
        await w.gate.gateRequest(request({ path: "/admin/users" })),
      ),
    ).toBe(true);
    expect(await w.gate.gateRequest(request({ path: "/v1/items" }))).toBe(
      "allow",
    );
  });

  it("is told in the gateway's own words, with the host and without the parent's id", async () => {
    const w = world({});
    const decision = await w.gate.gateRequest(request());
    expect(decision).toMatchObject({
      verdict: "refuse",
      basis: "parent",
      response: {
        status: 403,
        headers: { [PLATFORM_REFUSAL_HEADER]: "egress" },
      },
    });
    const body = typeof decision === "object" ? decision.response.body : "";
    expect(body).toContain(HOST);
    expect(body).toContain("the owner allows");
    expect(body).not.toContain(BUILDER);
  });
});

describe("what passes with no rule of the parent", () => {
  it("an address of the platform itself", async () => {
    const w = world({ platform: ["store.platform.test:9000"] });
    expect(
      await w.gate.gateRequest(
        request({ host: "store.platform.test", port: 9000 }),
      ),
    ).toBe("allow");
  });

  it("a host of a model provider the parent holds, over the parent's own deny rule as for the parent itself", async () => {
    const w = world({
      rules: { [BUILDER]: [deny(HOST)] },
      providerHosts: { [BUILDER]: [HOST] },
    });
    expect(await w.gate.gateRequest(request())).toBe("allow");
  });

  it("but never a provider only the sub-agent is said to hold", async () => {
    const w = world({ providerHosts: { [TESTER]: [HOST] } });
    expect(refusedByParent(await w.gate.gateRequest(request()))).toBe(true);
  });
});

describe("an answer that took long", () => {
  it("is refused when the parent lost its rule while the check waited", async () => {
    const w = world({
      rules: { [BUILDER]: [allow(HOST)] },
      check: () => {
        w.rules[BUILDER] = [];
        return "allow";
      },
    });
    const decision = await w.gate.gateRequest(request());
    expect(refusedByParent(decision)).toBe(true);
    expect(w.asked).toHaveLength(1);
  });

  it("stays a denial when the check denied, with no second read of the parent", async () => {
    const w = world({
      rules: { [BUILDER]: [allow(HOST)] },
      check: () => "deny",
    });
    expect(await w.gate.gateRequest(request())).toBe("deny");
    expect(w.parentRead).toEqual([BUILDER]);
  });
});

describe("a request the gateway did not open", () => {
  it("passes where the parent allows the whole host", async () => {
    const w = world({ rules: { [BUILDER]: [allow(HOST)] } });
    expect(await w.gate.gateRequest(unread())).toBe("allow");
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
    "is refused where the parent reads requests to the host: %s",
    async (_name, reading) => {
      const w = world({ rules: { [BUILDER]: [allow(HOST), reading] } });
      expect(refusedByParent(await w.gate.gateRequest(unread()))).toBe(true);
      expect(w.asked).toEqual([]);
    },
  );

  it("is refused for a CONNECT too, whose path the gateway did not read", async () => {
    const w = world({
      rules: { [BUILDER]: [allow(HOST), deny(HOST, "/admin/*")] },
    });
    expect(
      refusedByParent(await w.gate.gateRequest(unread({ method: "CONNECT" }))),
    ).toBe(true);
  });

  it("passes when the parent reads requests only to another host", async () => {
    const w = world({
      rules: {
        [BUILDER]: [allow(HOST), deny("other.example.test", "/admin/*")],
      },
    });
    expect(await w.gate.gateRequest(unread())).toBe("allow");
  });

  it("passes to a provider the parent holds, whose whole scope the parent reaches", async () => {
    const w = world({
      rules: { [BUILDER]: [deny(HOST, "/admin/*")] },
      providerHosts: { [BUILDER]: [HOST] },
    });
    expect(await w.gate.gateRequest(unread())).toBe("allow");
  });
});

describe("a parent that cannot be read", () => {
  it("fails the check, which the gateway answers as a denial", async () => {
    const gate = createWithinParentGate({
      gate: { gateRequest: async () => "allow" },
      parentOf: async () => {
        throw new Error("database is away");
      },
      ruleMatcher: { match: async () => null },
      providerScopes: { covers: async () => true },
      rulesOf: async () => [],
      platformAllowedAuthorities: [],
    });
    await expect(gate.gateRequest(request())).rejects.toThrow(
      "database is away",
    );
  });

  it("fails the check when the parent's rules cannot be read", async () => {
    const gate = createWithinParentGate({
      gate: { gateRequest: async () => "allow" },
      parentOf: async () => BUILDER,
      ruleMatcher: {
        match: async () => {
          throw new Error("database is away");
        },
      },
      providerScopes: { covers: async () => true },
      rulesOf: async () => [],
      platformAllowedAuthorities: [],
    });
    await expect(gate.gateRequest(request())).rejects.toThrow(
      "database is away",
    );
  });
});

describe("the api-server's own wiring", () => {
  const SRC = new URL("../../", import.meta.url).pathname;
  const THE_CHECK = "modules/approvals/services/ext-authz-gate.ts";
  const THE_WIRING = "modules/approvals/compose.ts";
  const builds = /\bcreateExtAuthzGate\s*\(/gu;
  const sources = readdirSync(SRC, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .filter((entry) => !entry.parentPath.includes("__tests__"))
    .map((entry) => join(entry.parentPath, entry.name))
    .map((file) => ({
      path: relative(SRC, file),
      text: readFileSync(file, "utf8"),
    }));

  // TEST_SCENARIO: every source file of the api-server, searched for a place that builds the egress check. Only the wiring may, and there the check is handed straight to the wrapper and to no name of its own, so nothing can pass the gateway an egress check without it.
  it("builds the egress check once, inside the wrapper, and under no name of its own", () => {
    expect(
      sources
        .filter(({ path }) => path !== THE_CHECK)
        .filter(({ text }) => text.match(builds))
        .map(({ path }) => path),
    ).toEqual([THE_WIRING]);
    const wiring = sources.find(({ path }) => path === THE_WIRING)!.text;
    expect(wiring.match(builds)).toHaveLength(1);
    expect(wiring).toMatch(
      /createWithinParentGate\(\{[^}]*\bgate: createExtAuthzGate\(/u,
    );
  });

  // TEST_SCENARIO: the search above finds the check's own definition, so an empty result is not a search that reads nothing.
  it("finds the check where it is defined", () => {
    expect(
      sources.find(({ path }) => path === THE_CHECK)?.text.match(builds),
    ).toHaveLength(1);
  });
});
