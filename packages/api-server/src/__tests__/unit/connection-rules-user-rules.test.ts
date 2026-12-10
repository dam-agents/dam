// TEST_OVERVIEW: a Connection's grant writes an allow for each of its hosts unless a rule of the owner's keeps it out. A manual rule on the host does: it is how an owner narrows a Connection's rule, by editing it. A rule from the inbox decides one held request: an inbox allow never keeps the Connection's allow out, and an inbox deny does only where the allow would undo it — the same host and port, every method, a path both may match, and the gate does not try the deny first.
import { describe, expect, it } from "vitest";
import type { EgressRuleRow } from "../../modules/egress-rules/domain/types.js";
import type {
  EgressRulesRepository,
  NewEgressRule,
} from "../../modules/egress-rules/infrastructure/egress-rules-repository.js";
import { createConnectionRulesSync } from "../../modules/egress-rules/services/connection-rules-sync.js";

function userRule(
  host: string,
  overrides: Partial<EgressRuleRow> = {},
): EgressRuleRow {
  return {
    id: `user:${host}:${overrides.verdict ?? "allow"}:${overrides.pathPattern ?? "*"}`,
    agentId: "a1",
    host,
    method: "*",
    pathPattern: "*",
    verdict: "allow",
    decidedBy: "user-1",
    decidedAt: new Date(0),
    status: "active",
    source: "manual",
    ...overrides,
  };
}

function fakeRepo(seed: EgressRuleRow[]) {
  const rows = [...seed];
  const repo = {
    listConnectionDerivedForAgent: async (agentId: string) =>
      rows.filter(
        (r) =>
          r.agentId === agentId &&
          r.status === "active" &&
          r.source.startsWith("connection:"),
      ),
    listConnectionKeptOutForAgent: async (agentId: string) =>
      rows.filter(
        (r) =>
          r.agentId === agentId &&
          r.status === "revoked" &&
          r.source.startsWith("connection:"),
      ),
    insertKeptOut: async (row: NewEgressRule) => {
      rows.push({ ...row, decidedAt: new Date(0), status: "revoked" });
    },
    forget: async (id: string) => {
      const index = rows.findIndex((x) => x.id === id);
      if (index >= 0) rows.splice(index, 1);
    },
    listUserRulesForHost: async (agentId: string, host: string) =>
      rows.filter(
        (r) =>
          r.agentId === agentId &&
          r.host === host &&
          r.status === "active" &&
          (r.source === "manual" || r.source === "inbox"),
      ),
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

async function grantGithub(
  seed: EgressRuleRow[],
  hosts: Array<{ host: string; port?: number; pathPattern?: string }> = [
    { host: "api.github.com" },
  ],
) {
  const { repo, rows } = fakeRepo(seed);
  await createConnectionRulesSync({ repo }).syncForAgent({
    agentId: "a1",
    decidedBy: "sub-1",
    grants: new Map([["conn-2", { hosts }]]),
    ownedSourceIds: new Set(["conn-2"]),
  });
  return rows.filter((r) => r.source === "connection:conn-2");
}

describe("connection-rules-sync: an inbox rule that does not lose to the Connection's allow keeps it", () => {
  // TEST_SCENARIO: an agent's owner approved one tarball path of api.github.com from the inbox while the old Connection's allow was revoked; when the Connection was replaced, the new one wrote its rules for the other GitHub hosts but none for api.github.com, so every other call there was held. The narrow approval must not keep the Connection's host-wide allow out (#7164).
  it("writes the Connection's allow over a narrow allow approved from the inbox", async () => {
    const written = await grantGithub([
      userRule("api.github.com", {
        source: "inbox",
        pathPattern: "/repos/o/r/tarball/abc",
      }),
    ]);

    expect(written).toEqual([
      expect.objectContaining({
        host: "api.github.com",
        method: "*",
        pathPattern: "*",
        verdict: "allow",
      }),
    ]);
  });

  // TEST_SCENARIO: an inbox deny for one path is tried by the gate before the Connection's host-wide allow, so it still decides its own requests; the allow is written for the rest of the host.
  it("writes the Connection's allow over a narrow inbox deny the gate tries first", async () => {
    const written = await grantGithub([
      userRule("api.github.com", {
        source: "inbox",
        verdict: "deny",
        pathPattern: "/repos/o/secret/*",
      }),
    ]);

    expect(written).toHaveLength(1);
  });

  // TEST_SCENARIO: an inbox deny for one method is tried before an allow for every method, so the Connection's allow does not undo it and is written.
  it("writes the Connection's allow over an inbox deny for one method", async () => {
    const written = await grantGithub([
      userRule("api.github.com", {
        source: "inbox",
        verdict: "deny",
        method: "DELETE",
      }),
    ]);

    expect(written).toHaveLength(1);
  });

  // TEST_SCENARIO: an inbox deny on another port of the host speaks for other requests than the Connection's allow for the default port.
  it("writes the Connection's allow over an inbox deny on another port", async () => {
    const written = await grantGithub([
      userRule("api.github.com", {
        source: "inbox",
        verdict: "deny",
        port: 8443,
      }),
    ]);

    expect(written).toHaveLength(1);
  });
});

describe("connection-rules-sync: a manual rule, or an inbox deny the allow would undo, keeps it out", () => {
  // TEST_SCENARIO: an owner who edited the Connection's host-wide allow into one path made it a manual rule; a sync for a new Connection id must not write the host-wide allow back beside it.
  it("writes no allow over a manual rule the owner narrowed", async () => {
    const written = await grantGithub([
      userRule("api.github.com", { pathPattern: "/repos/o/r/*" }),
    ]);

    expect(written).toEqual([]);
  });

  // TEST_SCENARIO: the owner denied the whole host from the inbox; a host-wide allow from the Connection would tie with it and the gate breaks a tie in no fixed order, so the allow is not written.
  it("writes no allow over a host-wide inbox deny", async () => {
    const written = await grantGithub([
      userRule("api.github.com", { verdict: "deny", source: "inbox" }),
    ]);

    expect(written).toEqual([]);
  });

  // TEST_SCENARIO: the Connection's allow names a longer path inside a prefix the owner denied from the inbox, so the gate would try the allow first and let through what the owner denied.
  it("writes no allow for a path inside a shorter denied prefix", async () => {
    const written = await grantGithub(
      [
        userRule("api.github.com", {
          source: "inbox",
          verdict: "deny",
          pathPattern: "/repos/*",
        }),
      ],
      [{ host: "api.github.com", pathPattern: "/repos/o/r/*" }],
    );

    expect(written).toEqual([]);
  });

  // TEST_SCENARIO: a rule of the owner's keeps out only the Connection's allow for its own host; the Connection's other hosts are written.
  it("still writes the Connection's other hosts", async () => {
    const written = await grantGithub(
      [userRule("api.github.com", { pathPattern: "/repos/o/r/*" })],
      [{ host: "api.github.com" }, { host: "uploads.github.com" }],
    );

    expect(written.map((r) => r.host)).toEqual(["uploads.github.com"]);
  });
});
