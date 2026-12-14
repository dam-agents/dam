import { describe, expect, it } from "vitest";
import { PLATFORM_ENVIRONMENTS_SOURCE } from "api-server-api";
import {
  hostCopy,
  type CopyRule,
} from "../../modules/egress-rules/domain/host-copy.js";
import { hostMatchCandidates } from "../../modules/egress-rules/domain/host-match.js";
import { denyIgnoresPathCase } from "../../modules/egress-rules/domain/path-case.js";
import { rulePortCovers } from "../../modules/egress-rules/domain/port-match.js";

// TEST_OVERVIEW: what a parent's copy of its network rules for one named host writes on its sub-agent. Named cases pin each refusal. A randomised check replays requests through the gate's own order, written out here as its query reads it, and shows that after a copy the sub-agent lets through no request that neither its parent nor its earlier rules let through, and lifts no deny it held.

const rule = (over: Partial<CopyRule> = {}): CopyRule => ({
  host: "api.weather.test",
  method: "*",
  pathPattern: "*",
  verdict: "allow",
  source: "manual",
  ...over,
});

describe("what a copy for one host writes", () => {
  // TEST_SCENARIO: the parent allows the host and denies one method there; the sub-agent holds nothing for it. Both rules are copied, the deny first.
  it("copies every rule of the parent for exactly that host, its denies with its allows", () => {
    const parent = [
      rule(),
      rule({ method: "DELETE", verdict: "deny" }),
      rule({ host: "api.news.test" }),
      rule({ host: "*.weather.test" }),
    ];
    expect(hostCopy("API.weather.test", parent, [])).toEqual({
      ok: true,
      host: "api.weather.test",
      rules: [
        {
          host: "api.weather.test",
          method: "DELETE",
          pathPattern: "*",
          verdict: "deny",
        },
        {
          host: "api.weather.test",
          method: "*",
          pathPattern: "*",
          verdict: "allow",
        },
      ],
    });
  });

  // TEST_SCENARIO: the sub-agent already holds the parent's rule as the parent holds it, so a second copy writes nothing more
  it("does not write twice a rule the sub-agent already holds", () => {
    expect(hostCopy("api.weather.test", [rule()], [rule()])).toEqual({
      ok: true,
      host: "api.weather.test",
      rules: [],
    });
  });

  // TEST_SCENARIO: an earlier copy wrote the parent's deny with its allow on the sub-agent; the same copy again has nothing left to write, so the deny it wrote does not refuse it
  it("lets a copy repeat that has nothing left to write, a deny among it", () => {
    const parent = [rule(), rule({ method: "DELETE", verdict: "deny" })];
    const copied = [
      rule({ source: "inherited" }),
      rule({ method: "DELETE", verdict: "deny", source: "inherited" }),
    ];
    expect(hostCopy("api.weather.test", parent, copied)).toEqual({
      ok: true,
      host: "api.weather.test",
      rules: [],
    });
  });

  // TEST_SCENARIO: the parent got one more rule for the host after an earlier copy wrote its deny on the sub-agent; a copy that would write the new rule meets that deny, and is refused as any deny of the sub-agent refuses it
  it("refuses a copy that would add a rule where the sub-agent holds a deny an earlier copy wrote", () => {
    const parent = [
      rule(),
      rule({ method: "DELETE", verdict: "deny" }),
      rule({ method: "GET", pathPattern: "/v2/*" }),
    ];
    const copied = [
      rule({ source: "inherited" }),
      rule({ method: "DELETE", verdict: "deny", source: "inherited" }),
    ];
    expect(hostCopy("api.weather.test", parent, copied)).toEqual({
      ok: false,
      refusal: { reason: "sub-agent-deny" },
    });
  });

  // TEST_SCENARIO: a wildcard host or an empty one is never copied; a person grants those
  it.each(["*", "*.weather.test", " ", "api.*.test"])(
    "refuses the host %j",
    (host) => {
      expect(hostCopy(host, [rule({ host: "*" })], [])).toEqual({
        ok: false,
        refusal: { reason: "wildcard-host" },
      });
    },
  );

  // TEST_SCENARIO: the parent reaches the host only through a wildcard rule, or not at all; it has no rule for exactly that host to copy
  it("refuses a host the parent has no rule for", () => {
    expect(
      hostCopy("api.weather.test", [rule({ host: "*.weather.test" })], []),
    ).toEqual({ ok: false, refusal: { reason: "no-rule" } });
  });

  // TEST_SCENARIO: the platform's own rule is the owner's; no Agent passes it on
  it("refuses the host of the platform's own rule", () => {
    expect(
      hostCopy(
        "api.weather.test",
        [rule({ source: PLATFORM_ENVIRONMENTS_SOURCE })],
        [],
      ),
    ).toEqual({ ok: false, refusal: { reason: "platform-rule" } });
  });

  // TEST_SCENARIO: the owner denied the sub-agent part of the host, or every subdomain of its domain, or every host; a copied rule of the exact host would outrank each, so only the owner changes that host
  it.each(["api.weather.test", "*.weather.test", "*"])(
    "refuses a host the sub-agent holds a deny for, on %s",
    (denied) => {
      expect(
        hostCopy(
          "api.weather.test",
          [rule()],
          [rule({ host: denied, method: "GET", verdict: "deny" })],
        ),
      ).toEqual({ ok: false, refusal: { reason: "sub-agent-deny" } });
    },
  );

  // TEST_SCENARIO: the sub-agent's deny is for another host, which the gate never reads for this one
  it("copies beside a deny for another host", () => {
    const copy = hostCopy(
      "api.weather.test",
      [rule()],
      [rule({ host: "api.news.test", verdict: "deny" })],
    );
    expect(copy.ok).toBe(true);
  });

  // TEST_SCENARIO: the parent denies what the sub-agent allows with the same match key; the deny cannot be written beside it, so the copy is refused, not written without it
  it("refuses a copy whose deny would meet the sub-agent's allow of the same key", () => {
    expect(
      hostCopy(
        "api.weather.test",
        [rule(), rule({ method: "GET", pathPattern: "/a*", verdict: "deny" })],
        [rule({ method: "GET", pathPattern: "/a*" })],
      ),
    ).toEqual({ ok: false, refusal: { reason: "clash" } });
  });
});

interface Request {
  host: string;
  port: number;
  tls: boolean;
  method: string;
  path: string;
}

const likeOf = (pattern: string, flags: string): RegExp =>
  new RegExp(
    `^${pattern
      .split("*")
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
    flags,
  );

/* UNIT_BOUNDARY_DESCRIPTION: the gate's decision for one request, as its query makes it: the rules of the request's host candidates that match its method and path, ordered by the exact host first, then a named method, a named path, a longer path, and a deny before an allow, and the first of those whose port covers the request. A deny on a host that ignores path case matches a path in any letter case. */
function decide(rules: readonly CopyRule[], request: Request): string | null {
  const host = request.host.toLowerCase();
  const candidates = hostMatchCandidates(host);
  const rank = (r: CopyRule): number[] => [
    r.host.toLowerCase() === host ? 0 : r.host === "*" ? 2 : 1,
    r.method === "*" ? 1 : 0,
    r.pathPattern === "*" ? 1 : 0,
    -[...r.pathPattern].length,
    r.verdict === "deny" ? 0 : 1,
  ];
  const before = (a: number[], b: number[]): number => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
    return 0;
  };
  const matching = rules
    .filter(
      (r) =>
        candidates.includes(r.host.toLowerCase()) &&
        (r.method === "*" || r.method === request.method) &&
        (likeOf(r.pathPattern, "").test(request.path) ||
          (r.verdict === "deny" &&
            denyIgnoresPathCase(host) &&
            likeOf(r.pathPattern, "i").test(request.path))),
    )
    .sort((a, b) => before(rank(a), rank(b)));
  return (
    matching.find((r) => rulePortCovers(r.port, request.port, request.tls))
      ?.verdict ?? null
  );
}

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const HOSTS = [
  "api.github.com",
  "API.github.com",
  "*.github.com",
  "*",
  "x.github.com",
];
const METHODS = ["*", "GET", "POST"];
const PATHS = ["*", "/a*", "/A*", "/a/b", "/*", "/a", "/b*", "/a/*"];
const PORTS = [undefined, 443, 8443];
const REQUESTS: Request[] = [];
for (const host of ["api.github.com", "API.GitHub.com", "x.github.com"])
  for (const [port, tls] of [
    [443, true],
    [80, false],
    [8443, true],
  ] as const)
    for (const method of ["GET", "POST", "DELETE"])
      for (const path of ["/a", "/A", "/a/b", "/A/B", "/b", "/ab", "/"])
        REQUESTS.push({ host, port, tls, method, path });

describe("a copy never lets a sub-agent through more than its parent", () => {
  const pick = <T>(next: () => number, from: readonly T[]): T =>
    from[Math.floor(next() * from.length)]!;
  const rulesOf = (next: () => number, count: number): CopyRule[] =>
    Array.from({ length: count }, () => {
      const port = pick(next, PORTS);
      return {
        host: pick(next, HOSTS),
        ...(port !== undefined ? { port } : {}),
        method: pick(next, METHODS),
        pathPattern: pick(next, PATHS),
        verdict: next() < 0.4 ? "deny" : "allow",
        source: "manual",
      };
    });

  // TEST_SCENARIO: 3000 random pairs of rule sets on a host that ignores path case for a deny, each with its wildcard and other hosts, and every request of a fixed set. Wherever a copy is written, the sub-agent's decision after it lets a request through only when the parent lets it through or the sub-agent did before; every request it denied before it still denies; and a sub-agent that held nothing for the host decides every request there as its parent does.
  it("holds for every request, on every random pair of rule sets", () => {
    const next = random(7248);
    let written = 0;
    for (let round = 0; round < 3000; round++) {
      const parent = rulesOf(next, 1 + Math.floor(next() * 7));
      const sub = rulesOf(next, Math.floor(next() * 5));
      const copy = hostCopy("api.github.com", parent, sub);
      if (!copy.ok) continue;
      written++;
      const after = [
        ...sub,
        ...copy.rules.map((r) => ({ ...r, source: "inherited" })),
      ];
      const heldNothing = !sub.some(
        (r) => r.host.toLowerCase() === "api.github.com",
      );
      const caseOf = (request: unknown) =>
        JSON.stringify({ parent, sub, request });
      for (const request of REQUESTS) {
        const now = decide(after, request);
        if (decide(sub, request) === "deny" && now !== "deny")
          expect.fail(`a denied request is let through: ${caseOf(request)}`);
        if (
          now === "allow" &&
          decide(parent, request) !== "allow" &&
          decide(sub, request) !== "allow"
        )
          expect.fail(`the copy lets through more: ${caseOf(request)}`);
        const exactParent = decide(
          parent.filter((r) => r.host.toLowerCase() === "api.github.com"),
          request,
        );
        if (
          heldNothing &&
          exactParent !== null &&
          request.host.toLowerCase() === "api.github.com" &&
          now !== exactParent
        )
          expect.fail(
            `an empty sub-agent decides unlike its parent: ${caseOf(request)}`,
          );
      }
    }
    expect(written).toBeGreaterThan(500);
  }, 30_000);
});
