// TEST_OVERVIEW: the wrapper that holds every credential the gateway injects to the one the Agent's grant names now, against fakes. Builder holds a GitHub Connection through a derived key and a mail Connection through its own Secret; tester is its sub-agent. The scenarios pin that a matching credential passes to the check, that an unheld or stale one is refused before the check and again after it allows, that the wrapper only ever turns an allow into a refusal, what a gateway that names nothing gets, and that a grant that cannot be read fails the check.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { PLATFORM_REFUSAL_HEADER } from "api-server-api";
import type {
  ExtAuthzDecision,
  ExtAuthzGate,
  InjectedCredential,
} from "../../modules/approvals/services/ext-authz-gate.js";
import { createCredentialBindingGate } from "../../modules/approvals/services/credential-binding-gate.js";

const BUILDER = "builder";
const TESTER = "tester";
const GITHUB = "conn-github";
const MAIL = "conn-mail";
const NARROW = "github-1a2b3c";
const WIDE = "github-full";

type Request = Parameters<ExtAuthzGate["gateRequest"]>[0];

const request = (
  injects: readonly InjectedCredential[] | null | undefined,
  agentId = BUILDER,
): Request => ({
  agentId,
  host: "API.GitHub.com",
  port: 443,
  tls: true,
  method: "GET",
  path: "/repos/acme/app",
  ...(injects === undefined ? {} : { injects }),
});

/* UNIT_BOUNDARY_DESCRIPTION: a small stand-in for the held grants and the check it wraps. Each read of the grants takes the next state from `held`, so a scenario can change a grant while the check waits. */
function world(input: {
  held?: Record<string, Record<string, string | null>>[];
  check?: () => ExtAuthzDecision;
}) {
  const states = input.held ?? [
    { [BUILDER]: { [GITHUB]: NARROW, [MAIL]: null } },
  ];
  const asked: Request[] = [];
  const reads: string[] = [];
  const gate = createCredentialBindingGate({
    gate: {
      gateRequest: async (r) => {
        asked.push(r);
        return input.check?.() ?? "allow";
      },
    },
    heldKeysOf: async (agentId) => {
      const state = states[Math.min(reads.length, states.length - 1)] ?? {};
      reads.push(agentId);
      return new Map(Object.entries(state[agentId] ?? {}));
    },
    parentOf: async (agentId) => (agentId === TESTER ? BUILDER : null),
  });
  return { gate, asked, reads };
}

const refusal = (decision: ExtAuthzDecision) =>
  typeof decision === "object" && decision.basis === "credential"
    ? decision.response
    : null;

describe("a credential the grant names", () => {
  it.each<[string, InjectedCredential[]]>([
    [
      "the derived key the grant names",
      [{ connectionId: GITHUB, key: NARROW }],
    ],
    ["the Connection's own Secret", [{ connectionId: MAIL, key: null }]],
    [
      "both on one route",
      [
        { connectionId: GITHUB, key: NARROW },
        { connectionId: MAIL, key: null },
      ],
    ],
    ["no credential at all", []],
  ])("passes to the check: %s", async (_, injects) => {
    const w = world({});
    expect(await w.gate.gateRequest(request(injects))).toBe("allow");
    expect(w.asked).toHaveLength(1);
  });

  it.each<ExtAuthzDecision>([
    "deny",
    {
      verdict: "refuse",
      basis: "rule",
      response: { status: 403, headers: {}, body: "its own rule" },
    },
  ])("gets the check's own answer: %j", async (answer) => {
    const w = world({ check: () => answer });
    expect(
      await w.gate.gateRequest(
        request([{ connectionId: GITHUB, key: NARROW }]),
      ),
    ).toEqual(answer);
    expect(w.reads).toHaveLength(1);
  });

  it("reads no grant for a route that injects none", async () => {
    const w = world({});
    await w.gate.gateRequest(request([]));
    expect(w.reads).toEqual([]);
  });
});

describe("a credential the grant does not name", () => {
  it.each<[string, InjectedCredential, string]>([
    [
      "a wider key than the grant's",
      { connectionId: GITHUB, key: WIDE },
      "credential-stale",
    ],
    [
      "the Connection's own Secret where the grant names a key",
      { connectionId: GITHUB, key: null },
      "credential-stale",
    ],
    [
      "a key where the grant names the Connection's own Secret",
      { connectionId: MAIL, key: "mail-1" },
      "credential-stale",
    ],
    [
      "a Connection the Agent does not hold",
      { connectionId: "conn-other", key: null },
      "credential-unheld",
    ],
  ])(
    "is refused before the check, so nobody is asked to approve it: %s",
    async (_, injected) => {
      const w = world({});
      const decision = await w.gate.gateRequest(
        request([{ connectionId: MAIL, key: null }, injected]),
      );
      expect(refusal(decision)).toMatchObject({
        status: 403,
        headers: { [PLATFORM_REFUSAL_HEADER]: "egress" },
      });
      expect(w.asked).toEqual([]);
    },
  );

  it("is told in the gateway's own words, with the host and no key", async () => {
    const w = world({});
    const body = refusal(
      await w.gate.gateRequest(request([{ connectionId: GITHUB, key: WIDE }])),
    )?.body;
    expect(body).toContain("Blocked by the egress gateway, not the upstream");
    expect(body).toContain("api.github.com");
    expect(body).not.toContain(WIDE);
    expect(body).not.toContain(GITHUB);
  });

  it("is refused for a sub-agent still naming the parent's old key", async () => {
    const w = world({ held: [{ [TESTER]: { [GITHUB]: NARROW } }] });
    expect(
      refusal(
        await w.gate.gateRequest(
          request([{ connectionId: GITHUB, key: WIDE }], TESTER),
        ),
      ),
    ).not.toBeNull();
  });
});

describe("an answer that took long", () => {
  it("is refused when the grant changed while the check waited", async () => {
    const w = world({
      held: [
        { [BUILDER]: { [GITHUB]: WIDE } },
        { [BUILDER]: { [GITHUB]: NARROW } },
      ],
    });
    const decision = await w.gate.gateRequest(
      request([{ connectionId: GITHUB, key: WIDE }]),
    );
    expect(w.asked).toHaveLength(1);
    expect(refusal(decision)).not.toBeNull();
  });

  it("is refused when the grant was revoked while the check waited", async () => {
    const w = world({
      held: [{ [BUILDER]: { [GITHUB]: NARROW } }, { [BUILDER]: {} }],
    });
    expect(
      refusal(
        await w.gate.gateRequest(
          request([{ connectionId: GITHUB, key: NARROW }]),
        ),
      ),
    ).not.toBeNull();
  });
});

describe("a gateway that names nothing", () => {
  it.each([null, undefined])(
    "passes an Agent with no parent to the check: %s",
    async (injects) => {
      const w = world({});
      expect(await w.gate.gateRequest(request(injects))).toBe("allow");
      expect(w.reads).toEqual([]);
    },
  );

  it.each([null, undefined])(
    "refuses a sub-agent before the check: %s",
    async (injects) => {
      const w = world({});
      expect(
        refusal(await w.gate.gateRequest(request(injects, TESTER))),
      ).not.toBeNull();
      expect(w.asked).toEqual([]);
    },
  );
});

describe("a grant that cannot be read", () => {
  it("fails the check, which the gateway answers as a denial", async () => {
    const gate = createCredentialBindingGate({
      gate: { gateRequest: async () => "allow" },
      heldKeysOf: async () => {
        throw new Error("database is away");
      },
      parentOf: async () => null,
    });
    await expect(
      gate.gateRequest(request([{ connectionId: GITHUB, key: NARROW }])),
    ).rejects.toThrow("database is away");
  });
});

describe("the api-server's own wiring", () => {
  const SRC = new URL("../../", import.meta.url).pathname;
  const THE_WRAPPER = "modules/approvals/services/within-parent-gate.ts";
  const THE_WIRING = "modules/approvals/compose.ts";
  const builds = /\bcreateWithinParentGate\s*\(/gu;
  const sources = readdirSync(SRC, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .filter((entry) => !entry.parentPath.includes("__tests__"))
    .map((entry) => join(entry.parentPath, entry.name))
    .map((file) => ({
      path: relative(SRC, file),
      text: readFileSync(file, "utf8"),
    }));

  // TEST_SCENARIO: every source file of the api-server, searched for a place that builds the egress check with its parent bound. Only the wiring may, and there it is handed straight to this wrapper and to no name of its own, so the gateway is never answered by a check that skips the credential.
  it("builds the bounded check once, inside this wrapper, and under no name of its own", () => {
    expect(
      sources
        .filter(({ path }) => path !== THE_WRAPPER)
        .filter(({ text }) => text.match(builds))
        .map(({ path }) => path),
    ).toEqual([THE_WIRING]);
    const wiring = sources.find(({ path }) => path === THE_WIRING)!.text;
    expect(wiring.match(builds)).toHaveLength(1);
    expect(wiring).toMatch(
      /createCredentialBindingGate\(\{[^}]*\bgate: createWithinParentGate\(/u,
    );
  });
});
