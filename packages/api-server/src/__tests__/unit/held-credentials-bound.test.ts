// TEST_OVERVIEW: the bound that holds every credential the gateway injects to the one the Agent's grant names now, against fakes. Builder holds a GitHub Connection through a derived key and a mail Connection through its own Secret; tester is its sub-agent. The scenarios pin which credentials stay within the bound, that any other starts the usual refresh and is refused, and what a gateway that names nothing gets.
import { describe, expect, it } from "vitest";
import { PLATFORM_REFUSAL_HEADER } from "api-server-api";
import type { InjectedCredential } from "../../modules/approvals/services/ext-authz-gate.js";
import { heldCredentialsBound } from "../../modules/approvals/services/held-credentials-bound.js";

const BUILDER = "builder";
const TESTER = "tester";
const GITHUB = "conn-github";
const MAIL = "conn-mail";
const NARROW = "github-1a2b3c";
const WIDE = "github-full";

function world() {
  const reads: string[] = [];
  const refreshed: string[][] = [];
  const bound = heldCredentialsBound({
    heldKeysOf: async (agentId) => {
      reads.push(agentId);
      return new Map([
        [GITHUB, NARROW],
        [MAIL, null],
      ]);
    },
    parentOf: async (agentId) => (agentId === TESTER ? BUILDER : null),
    refresh: (...args) => refreshed.push(args),
  });
  const ask = (
    injects: readonly InjectedCredential[] | null | undefined,
    agentId = BUILDER,
  ) =>
    bound({
      agentId,
      host: "API.GitHub.com",
      port: 443,
      tls: true,
      method: "GET",
      path: "/repos/acme/app",
      ...(injects === undefined ? {} : { injects }),
    });
  return { ask, reads, refreshed };
}

const github = (key: string | null) => ({ connectionId: GITHUB, key });
const mail = (key: string | null) => ({ connectionId: MAIL, key });

describe("a credential the grant names", () => {
  it.each<[string, InjectedCredential[]]>([
    ["the derived key the grant names", [github(NARROW)]],
    ["the Connection's own Secret", [mail(null)]],
    ["both on one route", [github(NARROW), mail(null)]],
  ])("stays within the bound: %s", async (_, injects) => {
    const w = world();
    expect(await w.ask(injects)).toBeNull();
    expect(w.refreshed).toEqual([]);
  });

  it("reads no grant for a route that injects none", async () => {
    const w = world();
    expect(await w.ask([])).toBeNull();
    expect(w.reads).toEqual([]);
  });
});

describe("a credential the grant does not name", () => {
  it.each<[string, InjectedCredential, string]>([
    ["a wider key than the grant's", github(WIDE), "credential-stale"],
    [
      "the Connection's own Secret where the grant names a key",
      github(null),
      "credential-stale",
    ],
    [
      "a key where the grant names the Connection's own Secret",
      mail("mail-1"),
      "credential-stale",
    ],
    [
      "a Connection the Agent does not hold",
      { connectionId: "conn-other", key: null },
      "credential-unheld",
    ],
  ])(
    "is outside it, also beside one that is held, and starts one refresh: %s",
    async (_, injected, reason) => {
      const w = world();
      const other =
        injected.connectionId === MAIL ? github(NARROW) : mail(null);
      expect(await w.ask([other, injected])).toMatchObject({
        basis: "credential",
        reason,
        detail: { connection: injected.connectionId },
      });
      expect(w.refreshed).toEqual([[BUILDER, injected.connectionId]]);
    },
  );

  it("asks the agent to retry, in the gateway's own words, with the host and no key", async () => {
    const outside = await world().ask([github(WIDE)]);
    expect(outside?.response).toMatchObject({
      status: 503,
      headers: { [PLATFORM_REFUSAL_HEADER]: "egress", "retry-after": "5" },
    });
    expect(outside?.response.body).toContain("not by api.github.com");
    expect(outside?.response.body).not.toContain(WIDE);
    expect(outside?.response.body).not.toContain(GITHUB);
  });
});

describe("a gateway that names nothing", () => {
  it.each([null, undefined])(
    "passes an Agent with no parent, and refuses a sub-agent: %s",
    async (injects) => {
      const w = world();
      expect(await w.ask(injects)).toBeNull();
      expect(await w.ask(injects, TESTER)).toMatchObject({
        reason: "credentials-unsent",
      });
      expect(w.reads).toEqual([]);
    },
  );
});
