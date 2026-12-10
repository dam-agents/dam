// TEST_OVERVIEW: a Connection's rule that is kept out of an Agent stays out, whoever changes the Agent's Connections afterwards. A rule is kept out when a person removed it, or when the Agent that granted the Connection did not reach its host. The platform forgets the rules it withdraws itself, so only a decision leaves a kept-out row behind.
import { describe, expect, it } from "vitest";
import type { EgressRuleRow } from "../../modules/egress-rules/domain/types.js";
import type {
  EgressRulesRepository,
  NewEgressRule,
} from "../../modules/egress-rules/infrastructure/egress-rules-repository.js";
import {
  createConnectionRulesSync,
  type KeepOut,
} from "../../modules/egress-rules/services/connection-rules-sync.js";

function fakeRepo() {
  const rows: EgressRuleRow[] = [];
  const derived = (agentId: string, status: string) =>
    rows.filter(
      (r) =>
        r.agentId === agentId &&
        r.status === status &&
        r.source.startsWith("connection:"),
    );
  const repo = {
    listConnectionDerivedForAgent: async (agentId: string) =>
      derived(agentId, "active"),
    listConnectionKeptOutForAgent: async (agentId: string) =>
      derived(agentId, "revoked"),
    insertKeptOut: async (row: NewEgressRule) => {
      rows.push({ ...row, decidedAt: new Date(0), status: "revoked" });
    },
    forget: async (id: string) => {
      const index = rows.findIndex((x) => x.id === id);
      if (index >= 0) rows.splice(index, 1);
    },
    listUserRulesForHost: async () => [],
    insertOrPromoteFromPreset: async (row: NewEgressRule) => {
      const inserted: EgressRuleRow = {
        ...row,
        decidedAt: new Date(0),
        status: "active",
      };
      rows.push(inserted);
      return inserted;
    },
    revoke: async (id: string) => {
      const r = rows.find((x) => x.id === id);
      if (r) r.status = "revoked";
    },
    restorePresetSource: async () => {},
  } as unknown as EgressRulesRepository;
  return { repo, rows };
}

const WEATHER = { hosts: [{ host: "api.weather.test" }] };
const NEWS = { hosts: [{ host: "api.news.test" }] };

function world() {
  const { repo, rows } = fakeRepo();
  const sync = (
    grants: Record<string, { hosts: { host: string }[] }>,
    opts: { decidedBy?: string; keepOut?: KeepOut } = {},
  ) =>
    createConnectionRulesSync({ repo }).syncForAgent({
      agentId: "tester",
      decidedBy: opts.decidedBy ?? "ada",
      grants: new Map(Object.entries(grants)),
      ownedSourceIds: new Set(["weather", "news"]),
      ...(opts.keepOut ? { keepOut: opts.keepOut } : {}),
    });
  const active = () =>
    rows
      .filter((r) => r.status === "active")
      .map((r) => `${r.source} ${r.host}`)
      .sort();
  const keptOut = () =>
    rows
      .filter((r) => r.status === "revoked")
      .map((r) => `${r.source} ${r.host}`)
      .sort();
  return { repo, rows, sync, active, keptOut };
}

describe("a Connection's rule a person removed", () => {
  // TEST_SCENARIO: the owner removes the rule of a Connection's host, then anything syncs the same grants again, such as a rotated credential
  it("is not written again by the next sync of the same grants", async () => {
    const w = world();
    await w.sync({ weather: WEATHER });
    await w.repo.revoke(w.rows[0]!.id);

    await w.sync({ weather: WEATHER });

    expect(w.active()).toEqual([]);
  });

  // TEST_SCENARIO: the owner removes the rule, then the Agent is granted another Connection, which syncs every Connection it holds
  it("is not written again when the Agent gets another Connection", async () => {
    const w = world();
    await w.sync({ weather: WEATHER });
    await w.repo.revoke(w.rows[0]!.id);

    await w.sync({ weather: WEATHER, news: NEWS });

    expect(w.active()).toEqual(["connection:news api.news.test"]);
  });

  // TEST_SCENARIO: the owner removes the rule, the Connection is taken from the Agent and granted again; taking and granting must not be a way around the removal
  it("stays out when the Connection is taken away and given again", async () => {
    const w = world();
    await w.sync({ weather: WEATHER });
    await w.repo.revoke(w.rows[0]!.id);

    await w.sync({});
    await w.sync({ weather: WEATHER });

    expect(w.active()).toEqual([]);
    expect(w.keptOut()).toEqual(["connection:weather api.weather.test"]);
  });
});

describe("a rule the platform withdraws itself", () => {
  // TEST_SCENARIO: a Connection is taken from the Agent and given again with nothing removed by a person in between
  it("is forgotten, so granting the Connection again writes it", async () => {
    const w = world();
    await w.sync({ weather: WEATHER });

    await w.sync({});
    expect(w.rows).toEqual([]);
    await w.sync({ weather: WEATHER });

    expect(w.active()).toEqual(["connection:weather api.weather.test"]);
  });
});

describe("a host the granting principal of a Connection does not reach", () => {
  const actingLacksWeather: KeepOut = (connectionId, allow) =>
    connectionId === "weather" && allow.host === "api.weather.test";

  // TEST_SCENARIO: an Agent grants a Connection whose host its own rules do not let through
  it("is recorded as kept out, for the granting principal, and not written", async () => {
    const w = world();

    await w.sync(
      { weather: WEATHER },
      { decidedBy: "builder", keepOut: actingLacksWeather },
    );

    expect(w.active()).toEqual([]);
    expect(w.rows).toEqual([
      expect.objectContaining({
        status: "revoked",
        source: "connection:weather",
        host: "api.weather.test",
        method: "*",
        pathPattern: "*",
        verdict: "allow",
        decidedBy: "builder",
      }),
    ]);
  });

  // TEST_SCENARIO: after such a grant, a later sync runs with no granting principal at all, such as a rotated credential; it must not write the host the grant left out
  it("stays out at every later sync", async () => {
    const w = world();
    await w.sync({ weather: WEATHER }, { keepOut: actingLacksWeather });

    await w.sync({ weather: WEATHER });
    await w.sync({ weather: WEATHER, news: NEWS });

    expect(w.active()).toEqual(["connection:news api.news.test"]);
    expect(w.keptOut()).toEqual(["connection:weather api.weather.test"]);
  });

  // TEST_SCENARIO: the check names one Connection; the hosts of the Agent's other Connections are written as always
  it("keeps out only what the check names", async () => {
    const w = world();

    await w.sync(
      { weather: WEATHER, news: NEWS },
      { keepOut: actingLacksWeather },
    );

    expect(w.active()).toEqual(["connection:news api.news.test"]);
  });

  // TEST_SCENARIO: the Agent already holds the rule from an earlier grant; a later grant's check decides new rules only
  it("leaves a rule the Agent already holds", async () => {
    const w = world();
    await w.sync({ weather: WEATHER });

    await w.sync({ weather: WEATHER }, { keepOut: actingLacksWeather });

    expect(w.active()).toEqual(["connection:weather api.weather.test"]);
    expect(w.keptOut()).toEqual([]);
  });
});
