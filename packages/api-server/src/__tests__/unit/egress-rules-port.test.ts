import { readFileSync } from "node:fs";
import { noHostCopy, signedInOwner } from "../helpers/escalation.js";
import { load as parseYaml } from "js-yaml";
import { describe, it, expect } from "vitest";
import { createEgressRulesService } from "../../modules/egress-rules/services/egress-rules-service.js";
import { createEgressRuleWriter } from "../../modules/egress-rules/services/egress-rule-writer.js";
import { createConnectionRulesSync } from "../../modules/egress-rules/services/connection-rules-sync.js";
import { createKitRulesSeeder } from "../../modules/egress-rules/services/kit-rules-seeder.js";
import {
  createPresetSeeder,
  markTrustedRowsTakenOver,
} from "../../modules/egress-rules/services/preset-seeder.js";
import type { EgressRulesRepository } from "../../modules/egress-rules/infrastructure/egress-rules-repository.js";
import type { NewEgressRule } from "../../modules/egress-rules/infrastructure/egress-rules-repository.js";
import type { EgressRuleRow } from "../../modules/egress-rules/domain/types.js";
import type { AgentL7HostsPort } from "../../modules/egress-rules/infrastructure/k8s-agent-l7-hosts-port.js";

function rowFrom(r: NewEgressRule): EgressRuleRow {
  return {
    id: r.id,
    agentId: r.agentId,
    host: r.host,
    ...(r.port ? { port: r.port } : {}),
    method: r.method,
    pathPattern: r.pathPattern,
    verdict: r.verdict,
    decidedBy: r.decidedBy,
    decidedAt: new Date(0),
    status: "active",
    source: r.source,
  };
}

function fakeRepo(
  seed: EgressRuleRow[] = [],
  overrides: Partial<EgressRulesRepository> = {},
) {
  const rows = [...seed];
  const base: EgressRulesRepository = {
    insert: async (row) => {
      const r = rowFrom(row);
      rows.push(r);
      return r;
    },
    insertOrPromoteFromPreset: async (row) => {
      const r = rowFrom(row);
      rows.push(r);
      return r;
    },
    insertAll: async (all) => {
      rows.push(...all.map(rowFrom));
    },
    listConnectionDerivedForAgent: async () => [],
    listConnectionKeptOutForAgent: async (agentId) =>
      rows.filter(
        (r) =>
          r.agentId === agentId &&
          r.status === "revoked" &&
          r.source.startsWith("connection:"),
      ),
    insertKeptOut: async (row) => {
      rows.push({ ...rowFrom(row), status: "revoked" });
    },
    forget: async (id) => {
      const index = rows.findIndex((x) => x.id === id);
      if (index >= 0) rows.splice(index, 1);
    },
    listUserRulesForHost: async () => [],
    findMatch: async () => null,
    getActiveByTuple: async () => null,
    getById: async (id) => rows.find((r) => r.id === id) ?? null,
    revoke: async (id) => {
      const r = rows.find((x) => x.id === id);
      if (r) r.status = "revoked";
    },
    restorePresetSource: async (id) => {
      const r = rows.find((x) => x.id === id && x.status === "active");
      if (r?.presetSource) {
        r.source = r.presetSource;
        delete r.presetSource;
      }
    },
    markPresetUnderConnections: async () => {},
    markSeededConnectionRows: async () => 0,
    updateTakeOwnership: async () => null,
    listForAgent: async (agentId) =>
      rows.filter((r) => r.agentId === agentId && r.status === "active"),
    revokePresetRowsForAgent: async () => {},
    getPresetForAgent: async () => "none",
    listDistinctAgentIds: async () => [],
    deleteAllForAgent: async () => {},
    ...overrides,
  } as EgressRulesRepository;
  return { repo: base, rows };
}

function fakeL7Hosts() {
  const sets: Array<{ agentId: string; hosts: readonly string[] }> = [];
  const port: AgentL7HostsPort = {
    set: async (agentId, hosts) => {
      sets.push({ agentId, hosts });
    },
  };
  return { port, sets, last: () => sets[sets.length - 1] };
}

describe("egress-rules-service: reconverge projects the rule table onto spec.l7Hosts", () => {
  it("promotes a narrow rule's host on create", async () => {
    const { repo } = fakeRepo();
    const l7 = fakeL7Hosts();
    const svc = createEgressRulesService({
      ...signedInOwner(),
      copyHost: noHostCopy,
      repo,
      l7Hosts: l7.port,
      trustedHosts: [],
      isAgentOwnedBy: async () => true,
      ownerSub: "sub-1",
      actor: "sub-1",
      resolveUserEmail: async () => null,
    });

    await svc.create({
      agentId: "a1",
      host: "api.cluster.example",
      port: 6443,
      method: "*",
      pathPattern: "*",
      verdict: "allow",
    });

    expect(l7.last()).toEqual({
      agentId: "a1",
      hosts: ["api.cluster.example"],
    });
  });

  it("does NOT promote a plain host-only 443 rule (stays on the L4 path)", async () => {
    const { repo } = fakeRepo();
    const l7 = fakeL7Hosts();
    const svc = createEgressRulesService({
      ...signedInOwner(),
      copyHost: noHostCopy,
      repo,
      l7Hosts: l7.port,
      trustedHosts: [],
      isAgentOwnedBy: async () => true,
      ownerSub: "sub-1",
      actor: "sub-1",
      resolveUserEmail: async () => null,
    });

    await svc.create({
      agentId: "a1",
      host: "api.example.com",
      method: "*",
      pathPattern: "*",
      verdict: "allow",
    });

    expect(l7.last()).toEqual({ agentId: "a1", hosts: [] });
  });

  // TEST_SCENARIO: #6245 — a kit author writes `port: 443` to be explicit. The rule narrows nothing the passthrough path cannot check, so its host stays off the inspected chain, as with no port; the same rule with a path is still promoted.
  it("does NOT promote a host-wide rule that names port 443", async () => {
    const { repo } = fakeRepo();
    const l7 = fakeL7Hosts();
    const svc = createEgressRulesService({
      ...signedInOwner(),
      copyHost: noHostCopy,
      repo,
      l7Hosts: l7.port,
      trustedHosts: [],
      isAgentOwnedBy: async () => true,
      ownerSub: "sub-1",
      actor: "sub-1",
      resolveUserEmail: async () => null,
    });

    await svc.create({
      agentId: "a1",
      host: "api.example.com",
      port: 443,
      method: "*",
      pathPattern: "*",
      verdict: "allow",
    });
    expect(l7.last()).toEqual({ agentId: "a1", hosts: [] });

    await svc.create({
      agentId: "a1",
      host: "files.example.com",
      port: 443,
      method: "*",
      pathPattern: "/public/*",
      verdict: "allow",
    });
    expect(l7.last()).toEqual({ agentId: "a1", hosts: ["files.example.com"] });
  });

  it("demotes the host when the last narrowing on it is revoked", async () => {
    const seed = [
      rowFrom({
        id: "r1",
        agentId: "a1",
        host: "api.example.com",
        method: "GET",
        pathPattern: "/status/*",
        verdict: "allow",
        decidedBy: "sub-1",
        source: "manual",
      }),
    ];
    const { repo } = fakeRepo(seed);
    const l7 = fakeL7Hosts();
    const svc = createEgressRulesService({
      ...signedInOwner(),
      copyHost: noHostCopy,
      repo,
      l7Hosts: l7.port,
      trustedHosts: [],
      isAgentOwnedBy: async () => true,
      ownerSub: "sub-1",
      actor: "sub-1",
      resolveUserEmail: async () => null,
    });

    await svc.revoke("r1");

    expect(l7.last()).toEqual({ agentId: "a1", hosts: [] });
  });

  it("keeps the host promoted while another narrowing on it survives", async () => {
    const seed = [
      rowFrom({
        id: "r1",
        agentId: "a1",
        host: "api.example.com",
        method: "GET",
        pathPattern: "/a/*",
        verdict: "allow",
        decidedBy: "sub-1",
        source: "manual",
      }),
      rowFrom({
        id: "r2",
        agentId: "a1",
        host: "api.example.com",
        method: "POST",
        pathPattern: "/b/*",
        verdict: "allow",
        decidedBy: "sub-1",
        source: "manual",
      }),
    ];
    const { repo } = fakeRepo(seed);
    const l7 = fakeL7Hosts();
    const svc = createEgressRulesService({
      ...signedInOwner(),
      copyHost: noHostCopy,
      repo,
      l7Hosts: l7.port,
      trustedHosts: [],
      isAgentOwnedBy: async () => true,
      ownerSub: "sub-1",
      actor: "sub-1",
      resolveUserEmail: async () => null,
    });

    await svc.revoke("r1");

    expect(l7.last()).toEqual({ agentId: "a1", hosts: ["api.example.com"] });
  });
});

describe("egress-rule-writer: inbox verdicts reconverge the same way (#2322)", () => {
  it("promotes a narrow rule's host, projected from the agent's active rules", async () => {
    const { repo, rows } = fakeRepo();
    const l7 = fakeL7Hosts();
    const writer = createEgressRuleWriter({ repo, l7Hosts: l7.port });

    await writer.insert({
      id: "r1",
      agentId: "a1",
      host: "api.example.com",
      method: "GET",
      pathPattern: "/status/*",
      verdict: "allow",
      decidedBy: "agent-owner",
      source: "inbox",
    });

    expect(rows).toHaveLength(1);
    expect(l7.last()).toEqual({ agentId: "a1", hosts: ["api.example.com"] });
  });

  it("does NOT promote a host-wide rule (stays on the L4 path)", async () => {
    const { repo } = fakeRepo();
    const l7 = fakeL7Hosts();
    const writer = createEgressRuleWriter({ repo, l7Hosts: l7.port });

    await writer.insert({
      id: "r1",
      agentId: "a1",
      host: "api.example.com",
      method: "*",
      pathPattern: "*",
      verdict: "allow",
      decidedBy: "agent-owner",
      source: "inbox",
    });

    expect(l7.last()).toEqual({ agentId: "a1", hosts: [] });
  });

  it("never promotes the bare * host, even for a narrowing rule", async () => {
    const { repo } = fakeRepo();
    const l7 = fakeL7Hosts();
    const writer = createEgressRuleWriter({ repo, l7Hosts: l7.port });

    await writer.insert({
      id: "r1",
      agentId: "a1",
      host: "*",
      method: "GET",
      pathPattern: "/x",
      verdict: "allow",
      decidedBy: "sub-1",
      source: "inbox",
    });

    expect(l7.last()).toEqual({ agentId: "a1", hosts: [] });
  });

  it("excludes connection-derived rules (already TLS-terminated by their credential)", async () => {
    const seed = [
      rowFrom({
        id: "c1",
        agentId: "a1",
        host: "api.cluster.example",
        port: 6443,
        method: "*",
        pathPattern: "*",
        verdict: "allow",
        decidedBy: "sub-1",
        source: "connection:conn-1",
      }),
    ];
    const { repo } = fakeRepo(seed);
    const l7 = fakeL7Hosts();
    const writer = createEgressRuleWriter({ repo, l7Hosts: l7.port });

    await writer.insert({
      id: "m1",
      agentId: "a1",
      host: "api.example.com",
      method: "GET",
      pathPattern: "/x",
      verdict: "allow",
      decidedBy: "sub-1",
      source: "manual",
    });

    expect(l7.last()).toEqual({ agentId: "a1", hosts: ["api.example.com"] });
  });
});

describe("egress-rule-writer: the platform's Environments rule stays the platform's", () => {
  // TEST_SCENARIO: the owner writes their own allow for exactly the environments domain. Their rule is the platform's row, which stays the platform's, so its owner removing it later still tells the platform not to add it back.
  it("does not let a person's rule take over the platform's row", async () => {
    const platform = rowFrom({
      id: "p1",
      agentId: "a1",
      host: "*.env.example.com",
      method: "*",
      pathPattern: "*",
      verdict: "allow",
      decidedBy: "sub-1",
      source: "platform:environments",
    });
    const updateTakeOwnership = async () => {
      throw new Error("took over the platform's row");
    };
    const { repo } = fakeRepo([platform], {
      insert: async () => platform,
      updateTakeOwnership,
    });
    const writer = createEgressRuleWriter({
      repo,
      l7Hosts: fakeL7Hosts().port,
    });
    const outcome = await writer.insert({
      id: "m1",
      agentId: "a1",
      host: "*.env.example.com",
      method: "*",
      pathPattern: "*",
      verdict: "allow",
      decidedBy: "sub-1",
      source: "manual",
    });
    expect(outcome).toEqual({ kind: "duplicate", row: platform });
  });
});

describe("connection-rules-sync: threads port into the inserted rule", () => {
  it("passes the connection host's port through to the repository", async () => {
    const { repo, rows } = fakeRepo();
    const sync = createConnectionRulesSync({ repo });

    await sync.syncForAgent({
      agentId: "a1",
      decidedBy: "sub-1",
      grants: new Map([
        ["conn-1", { hosts: [{ host: "api.cluster.example", port: 6443 }] }],
      ]),
      ownedSourceIds: new Set(["conn-1"]),
    });

    const inserted = rows.find((r) => r.host === "api.cluster.example");
    expect(inserted).toMatchObject({
      host: "api.cluster.example",
      port: 6443,
      source: "connection:conn-1",
    });
  });
});

describe("connection-rules-sync: a revoked Connection hands a taken-over preset row back", () => {
  const connectionRow = (
    presetSource?: EgressRuleRow["source"],
  ): EgressRuleRow => ({
    id: "r1",
    agentId: "a1",
    host: "api.anthropic.com",
    method: "*",
    pathPattern: "*",
    verdict: "allow",
    decidedBy: "sub-1",
    decidedAt: new Date(0),
    status: "active",
    source: "connection:conn-1",
    ...(presetSource ? { presetSource } : {}),
  });

  const revokeConn1 = async (seeded: EgressRuleRow) => {
    const { repo, rows } = fakeRepo([seeded], {
      listConnectionDerivedForAgent: async () => [seeded],
    });
    await createConnectionRulesSync({ repo }).syncForAgent({
      agentId: "a1",
      decidedBy: "sub-1",
      grants: new Map(),
      ownedSourceIds: new Set(["conn-1"]),
    });
    return rows;
  };

  // TEST_SCENARIO: the trusted preset seeds api.anthropic.com; granting an Anthropic Connection takes that row over, and revoking the Connection (a switch to LiteLLM) used to revoke it, so Claude Code's own calls to the host raised an approval nobody expected. The row must go back to the preset.
  it("gives a row the Connection took over from the preset back to the preset", async () => {
    const rows = await revokeConn1(connectionRow("preset:trusted"));

    expect(rows).toEqual([
      expect.objectContaining({ status: "active", source: "preset:trusted" }),
    ]);
  });

  // TEST_SCENARIO: a user who revoked the preset row of a host, then granted a Connection for it, holds a row the Connection inserted fresh; revoking the Connection must not bring back the allow the user turned off. The platform forgets the row it withdraws, so no revoked row is left that would read as a person's removal.
  it("forgets a row the Connection inserted, even for a trusted host", async () => {
    const rows = await revokeConn1(connectionRow());

    expect(rows).toEqual([]);
  });
});

describe("kit-rules-seeder: a kit rule never silently loses to a preset row", () => {
  // TEST_SCENARIO: a kit that denies a host its preset already allows would otherwise leave the allow in place without a word; the seeder must refuse so apply can undo the create.
  it("refuses a kit rule whose verdict clashes with the row already there", async () => {
    const { repo } = fakeRepo([], {
      insertOrPromoteFromPreset: async (row) => ({
        ...rowFrom(row),
        verdict: "allow",
        source: "kit",
      }),
    });
    const seeder = createKitRulesSeeder({ repo, l7Hosts: fakeL7Hosts().port });

    await expect(
      seeder.seed(
        "a1",
        [
          {
            host: "github.com",
            method: "*",
            pathPattern: "*",
            verdict: "deny",
          },
        ],
        "sub-1",
      ),
    ).rejects.toThrow(/clashes/);
  });
});

describe("preset-seeder: rows taken over before the mark existed", () => {
  // TEST_SCENARIO: rows a Connection took over from the trusted preset before preset_source existed carry no mark, so revoking the Connection would still revoke them; the startup sweep marks them, for the trusted hosts and the trusted preset source.
  it("asks the repository to mark connection rows of the trusted hosts", async () => {
    const asked: Array<{ hosts: readonly string[]; source: string }> = [];
    const { repo } = fakeRepo([], {
      markSeededConnectionRows: async (hosts, source) => {
        asked.push({ hosts, source });
        return 2;
      },
    });
    const hosts = ["api.anthropic.com", "github.com"];

    const marked = await markTrustedRowsTakenOver({
      repo,
      trustedHosts: hosts,
    });

    expect(marked).toBe(2);
    expect(asked).toEqual([{ hosts, source: "preset:trusted" }]);
  });
});

describe("preset-seeder: the trusted preset is one write", () => {
  // TEST_SCENARIO: an agent create seeds every trusted host; one round trip per host put ~0.5 s on the create, so the hosts go in as one batch after the old preset rows are revoked.
  it("revokes the old preset rows, then inserts every trusted host in one call", async () => {
    const calls: string[] = [];
    const { repo, rows } = fakeRepo([], {
      revokePresetRowsForAgent: async () => {
        calls.push("revoke");
      },
      markPresetUnderConnections: async (_agentId, marked, source) => {
        calls.push(`mark:${marked.length}:${source}`);
      },
      insert: async () => {
        throw new Error("per-host insert");
      },
    });
    const batch = repo.insertAll;
    repo.insertAll = async (all) => {
      calls.push(`insertAll:${all.length}`);
      await batch(all);
    };
    const hosts = ["a.example", "b.example", "c.example"];
    await createPresetSeeder({ repo, trustedHosts: hosts }).seed(
      "agent-1",
      "trusted",
      "owner-1",
    );
    expect(calls).toEqual(["revoke", "insertAll:3", "mark:3:preset:trusted"]);
    expect(rows.map((r) => [r.host, r.source])).toEqual(
      hosts.map((h) => [h, "preset:trusted"]),
    );
  });
});

describe("preset-seeder: the chart's trusted hosts", () => {
  // TEST_SCENARIO: gh posts its own telemetry to cafe.github.com from the hidden `send-telemetry` command it runs after another command, so a new agent must not be asked to approve that host; the chart ships the preset list, and that one entry is what seeds the rule.
  it("seeds an allow rule for the host gh sends its telemetry to", async () => {
    const chart = parseYaml(
      readFileSync(
        new URL("../../../../../helm/values.yaml", import.meta.url),
        "utf8",
      ),
    ) as { apiServer: { trustedHosts: string[] } };
    const { repo, rows } = fakeRepo([]);

    await createPresetSeeder({
      repo,
      trustedHosts: chart.apiServer.trustedHosts,
    }).seed("agent-1", "trusted", "owner-1");

    expect(rows).toContainEqual(
      expect.objectContaining({
        host: "cafe.github.com",
        verdict: "allow",
        source: "preset:trusted",
      }),
    );
  });
});
