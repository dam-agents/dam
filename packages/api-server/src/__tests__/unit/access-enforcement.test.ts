// TEST_OVERVIEW: the one enforcement point (ADR-141): what it lets a request reach for each kind of caller and resource, that a call on a record that is missing, foreign or split across accounts is "not found", that a denial is thrown with the decision's reason, that every denial and every change made through a role other than the owner's is recorded, and that a request's context offers no service before a decision.
import { TRPCError } from "@trpc/server";
import {
  accountOfUser,
  PLATFORM_AGENT_KEY_SCOPES,
  type AgentResource,
  type ApiContext,
  type Authenticated,
  type Permission,
  type Target,
} from "api-server-api";
import { beforeEach, describe, expect, it, vi } from "vitest";

const securityLog = vi.hoisted(() => vi.fn());
vi.mock("../../core/security-log.js", () => ({ securityLog }));

import {
  createEnforcement,
  refuseWithheld,
} from "../../apps/api-server/access/enforcement.js";
import { createResourceResolver } from "../../apps/api-server/access/resources.js";
import { contextBeforeDecision } from "../../apps/api-server/trpc/before-decision.js";

const account = (owner: string) => ({
  kind: "account" as const,
  id: accountOfUser(owner),
  owner,
});
const agent = (
  id: string,
  owner: string,
  editors: string[] = [],
): AgentResource => ({
  kind: "agent",
  id,
  account: account(owner),
  parent: null,
  editors,
  actsAsOwner: false,
  restricted: false,
});

const AGENTS = new Map(
  [
    agent("triage", "ada", ["ben@example.test"]),
    agent("scratch", "ada"),
    { ...agent("vault", "ada"), restricted: true },
    agent("kims", "kim"),
    agent("kims-shared", "kim", ["ben@example.test"]),
  ].map((a) => [a.id, a]),
);
const SCHEDULES = new Map([
  ["nightly", { agentId: "triage" }],
  ["weekly", { agentId: "scratch" }],
  ["kims-nightly", { agentId: "kims" }],
  ["kims-shared-nightly", { agentId: "kims-shared" }],
]);
const APPROVALS = new Map([
  ["for-one", { agentIds: ["scratch"] }],
  ["for-both", { agentIds: ["scratch", "triage"] }],
  ["for-restricted-parent", { agentIds: ["scratch", "vault"] }],
  ["for-foreign-parent", { agentIds: ["scratch", "kims"] }],
]);

const { decide, permissionsOn } = createEnforcement({
  agentResource: async (id) => AGENTS.get(id) ?? null,
  subAgentsOf: async () => [],
  agentsOfAccount: async (account) =>
    [...AGENTS.values()].filter((a) => a.account.id === account),
  resourcesOf: createResourceResolver({
    agent: async (id) => AGENTS.get(id) ?? null,
    schedule: async (id) => SCHEDULES.get(id) ?? null,
    egressRule: async () => null,
    environment: async () => null,
    approval: async (id) => APPROVALS.get(id) ?? null,
    artifact: async (id) =>
      id === "adas-own" ? { owner: "ada", agentId: null } : null,
  }),
});

const person = (id: string, verifiedEmail: string | null = null) => ({
  kind: "user" as const,
  id,
  verifiedEmail,
  operator: id === "olga",
});
const signedIn = (id: string, email?: string): Authenticated => ({
  principal: person(id, email ?? null),
  credential: { kind: "session" },
});
const userKey = (id: string, scopes: Permission[]): Authenticated => ({
  principal: person(id),
  credential: { kind: "userKey", id: `${id}-key`, scopes },
});
const agentsOwnKey = (id: string, owner: string): Authenticated => ({
  principal: { kind: "agent", id, account: account(owner) },
  credential: {
    kind: "agentKey",
    id: `${id}-key`,
    scopes: PLATFORM_AGENT_KEY_SCOPES,
  },
});

const onAgent = (agentId: string): Target => ({
  on: "agent",
  agent: { kind: "agent", agentId },
});
const query = { path: "test.read", type: "query" as const };
const mutation = { path: "test.change", type: "mutation" as const };

const refusal = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error("expected a refusal");
    },
    (err: unknown) => {
      if (!(err instanceof TRPCError)) throw err;
      return err.code;
    },
  );

beforeEach(() => securityLog.mockClear());

describe("what the enforcement point lets a request reach", () => {
  // TEST_SCENARIO: the owner signed in, on their own Agent, reaches every Agent of their account, as the owner role on the account does.
  it("gives the owner every Agent of the account the Agent is in", async () => {
    await expect(
      decide(signedIn("ada"), "agents:manage", onAgent("triage"), mutation),
    ).resolves.toEqual({
      actor: person("ada"),
      account: accountOfUser("ada"),
      agents: "*",
    });
  });

  // TEST_SCENARIO: an editor managing a shared Agent's schedules acts in the owner's account, as themselves, on that one Agent only.
  it("gives an editor the owner's account and the one Agent named", async () => {
    await expect(
      decide(
        signedIn("ben", "ben@example.test"),
        "schedules:manage",
        { on: "agent", agent: { kind: "schedules", scheduleIds: ["nightly"] } },
        mutation,
      ),
    ).resolves.toEqual({
      actor: person("ben", "ben@example.test"),
      account: accountOfUser("ada"),
      agents: ["triage"],
    });
  });

  // TEST_SCENARIO: an Agent's own key reaches itself, across Agents too, and nothing else of the account.
  it("gives an Agent itself and nothing else", async () => {
    const triage = agentsOwnKey("triage", "ada");
    await expect(
      decide(triage, "schedules:manage", { on: "agents" }, query),
    ).resolves.toMatchObject({
      account: accountOfUser("ada"),
      agents: ["triage"],
    });
    await expect(
      decide(triage, "agents:read", onAgent("triage"), query),
    ).resolves.toMatchObject({ agents: ["triage"] });
    expect(
      await refusal(decide(triage, "agents:read", onAgent("scratch"), query)),
    ).toBe("NOT_FOUND");
    expect(
      await refusal(decide(triage, "agents:read", { on: "account" }, query)),
    ).toBe("FORBIDDEN");
  });

  // TEST_SCENARIO: an artifact of the owner's own is decided on the account it is in.
  it("decides an artifact of no Agent on its account", async () => {
    await expect(
      decide(
        signedIn("ada"),
        "artifacts:read",
        { on: "agent", agent: { kind: "artifact", artifactId: "adas-own" } },
        query,
      ),
    ).resolves.toMatchObject({ account: accountOfUser("ada"), agents: "*" });
    expect(
      await refusal(
        decide(
          signedIn("kim"),
          "artifacts:read",
          { on: "agent", agent: { kind: "artifact", artifactId: "adas-own" } },
          query,
        ),
      ),
    ).toBe("NOT_FOUND");
  });

  // TEST_SCENARIO: the install is reached only by an operator signed in, who reaches no Agent through it.
  it("gives the install to an operator signed in, and no Agent", async () => {
    await expect(
      decide(signedIn("olga"), "install:manage", { on: "install" }, mutation),
    ).resolves.toMatchObject({ account: accountOfUser("olga"), agents: [] });
    expect(
      await refusal(
        decide(signedIn("ada"), "install:manage", { on: "install" }, mutation),
      ),
    ).toBe("FORBIDDEN");
  });
});

describe("what the enforcement point refuses", () => {
  // TEST_SCENARIO: a record that does not exist, an Agent of someone else's and records of two accounts are each told "not found", so a refusal never shows what exists; the security record alone names the cause, so a refusal can be traced later.
  it("answers not found for missing, foreign and split records, and records why", async () => {
    const ada = signedIn("ada");
    const ben = signedIn("ben", "ben@example.test");
    const schedules = (scheduleIds: string[]): Target => ({
      on: "agent",
      agent: { kind: "schedules", scheduleIds },
    });
    for (const [caller, target, cause] of [
      [ada, onAgent("gone"), "missing"],
      [ada, schedules(["nightly", "gone"]), "missing"],
      [ada, schedules([]), "missing"],
      [ada, onAgent("kims"), "noRole"],
      [ada, schedules(["nightly", "kims-nightly"]), "noRole"],
      [ben, schedules(["nightly", "kims-shared-nightly"]), "twoAccounts"],
    ] as const) {
      securityLog.mockClear();
      expect(
        await refusal(decide(caller, "schedules:manage", target, mutation)),
      ).toBe("NOT_FOUND");
      expect(securityLog).toHaveBeenCalledExactlyOnceWith(
        "warn",
        "access.deny",
        expect.objectContaining({
          reason: "notFound",
          detail: expect.objectContaining({ cause }),
        }),
      );
    }
  });

  // TEST_SCENARIO: an editor asking for what their role does not include, and a key asking for what its scopes do not name, are refused as forbidden, and each refusal is recorded.
  it("refuses a role that lacks the permission and a key that lacks the scope", async () => {
    expect(
      await refusal(
        decide(
          signedIn("ben", "ben@example.test"),
          "editors:manage",
          onAgent("triage"),
          mutation,
        ),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await refusal(
        decide(
          userKey("ada", ["agents:read"]),
          "schedules:manage",
          onAgent("triage"),
          mutation,
        ),
      ),
    ).toBe("FORBIDDEN");
    expect(securityLog).toHaveBeenCalledTimes(2);
    expect(securityLog).toHaveBeenCalledWith(
      "warn",
      "access.deny",
      expect.objectContaining({ actor: "ben", reason: "roleLacks" }),
    );
    expect(securityLog).toHaveBeenCalledWith(
      "warn",
      "access.deny",
      expect.objectContaining({ actor: "ada", reason: "scopeLacks" }),
    );
  });

  // TEST_SCENARIO: an approval can name the asking sub-agent's parent, and an answer is then about both. The owner answers it. Neither Agent answers it with its own key, not even the parent, and what stays allowed is refused when the parent is Restricted, though the sub-agent is not. A parent outside the owner's account makes the approval not found.
  it("decides an approval on every Agent it names", async () => {
    const answers = (approvalId: string): Target => ({
      on: "agent",
      agent: { kind: "approvals", approvalIds: [approvalId] },
    });
    const ada = signedIn("ada");
    const allowAlways = "egressAllowances:manage";
    for (const approvalId of ["for-one", "for-both"])
      await expect(
        decide(ada, allowAlways, answers(approvalId), mutation),
      ).resolves.toMatchObject({ actor: person("ada") });
    for (const agentId of ["scratch", "triage"])
      expect(
        await refusal(
          decide(
            agentsOwnKey(agentId, "ada"),
            "approvals:manage",
            answers("for-both"),
            mutation,
          ),
        ),
      ).toBe("NOT_FOUND");
    expect(
      await refusal(
        decide(ada, allowAlways, answers("for-restricted-parent"), mutation),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await refusal(
        decide(
          ada,
          "approvals:manage",
          answers("for-foreign-parent"),
          mutation,
        ),
      ),
    ).toBe("NOT_FOUND");
  });

  // TEST_SCENARIO: a person whose key carries no email is no editor, so a shared Agent is not found for the key.
  it("finds no shared Agent for an editor's key", async () => {
    expect(
      await refusal(
        decide(
          userKey("ben", ["agents:read"]),
          "agents:read",
          onAgent("triage"),
          query,
        ),
      ),
    ).toBe("NOT_FOUND");
  });
});

describe("what the enforcement point records", () => {
  // TEST_SCENARIO: a change an editor makes is recorded naming the editor, the role and the account's owner; the owner's own change and any read are not.
  it("records each change made through a role other than the owner's", async () => {
    const schedule = {
      on: "agent" as const,
      agent: { kind: "schedules" as const, scheduleIds: ["nightly"] },
    };
    await decide(signedIn("ada"), "schedules:manage", schedule, mutation);
    await decide(
      signedIn("ben", "ben@example.test"),
      "schedules:manage",
      schedule,
      query,
    );
    expect(securityLog).not.toHaveBeenCalled();
    await decide(
      signedIn("ben", "ben@example.test"),
      "schedules:manage",
      schedule,
      mutation,
    );
    expect(securityLog).toHaveBeenCalledWith(
      "info",
      "access.allow",
      expect.objectContaining({
        actor: "ben",
        agentId: "triage",
        detail: expect.objectContaining({
          role: "editor",
          accountOwner: "ada",
          procedure: "test.change",
          permission: "schedules:manage",
        }),
      }),
    );
  });
});

describe("which permissions a caller holds on one Agent", () => {
  // TEST_SCENARIO: the permissions a socket screens its calls with are the ones the decision allows on that Agent, and none on an Agent that does not exist.
  it("answers by the same decision", async () => {
    const among: Permission[] = ["terminal:manage", "agents:read"];
    expect([
      ...(await permissionsOn(
        signedIn("ben", "ben@example.test"),
        "triage",
        among,
      )),
    ]).toEqual(["agents:read"]);
    expect([
      ...(await permissionsOn(signedIn("ada"), "triage", among)),
    ]).toEqual(among);
    expect([...(await permissionsOn(signedIn("ada"), "gone", among))]).toEqual(
      [],
    );
  });
});

describe("a request's context before its decision", () => {
  // TEST_SCENARIO: any service asked of a context before the enforcement point decided throws, while who calls, the enforcement point and the terms are there.
  it("offers no service before the decision", () => {
    const ctx: ApiContext = contextBeforeDecision({
      caller: signedIn("ada"),
      enforce: async () => {
        throw new Error("not in this test");
      },
      terms: {} as ApiContext["terms"],
      provisionAssistant: () => {},
      e2eEnabled: false,
      featureModes: {} as ApiContext["featureModes"],
      telemetryBackend: false,
    });
    expect(ctx.caller).toEqual(signedIn("ada"));
    expect(() => ctx.agents).toThrow(/before the request's access was decided/);
    expect(() => ctx.access).toThrow(/before the request's access was decided/);
    expect((ctx as unknown as { then?: unknown }).then).toBeUndefined();
  });
});

describe("a user's key on an account with a Restricted Agent", () => {
  // TEST_SCENARIO: a user's key reaches every Agent of its account but the Restricted ones, also through the owner's role on the account: a call across Agents names the others and what it leaves out, a call that names the Restricted Agent is refused, and so is renaming or deleting it through its holder. The same owner signed in reaches all of them.
  it("leaves the Restricted Agent out of what the key reaches", async () => {
    const key = userKey("ada", ["agents:read", "agents:manage"]);
    expect(
      await decide(key, "agents:read", { on: "agents" }, query),
    ).toMatchObject({ agents: ["triage", "scratch"], withheld: ["vault"] });
    expect(
      await refusal(decide(key, "agents:read", onAgent("vault"), query)),
    ).toBe("FORBIDDEN");
    expect(
      await refusal(
        decide(
          key,
          "agents:manage",
          { on: "holder", agentId: "vault" },
          mutation,
        ),
      ),
    ).toBe("FORBIDDEN");
    const signedInAccess = await decide(
      signedIn("ada"),
      "agents:read",
      { on: "agents" },
      query,
    );
    expect(signedInAccess.agents).toBe("*");
    expect(signedInAccess.withheld).toBeUndefined();
  });

  // TEST_SCENARIO: a call decided on the account that names the Restricted Agent in its input is refused for the key and recorded as a denial; one that names another Agent, and the same call by the owner signed in, go on.
  it("refuses and records an account call that names the Restricted Agent", async () => {
    const key = userKey("ada", ["kits:manage"]);
    const access = await decide(
      key,
      "kits:manage",
      { on: "account" },
      mutation,
    );
    const call = { path: "starterKits.startUpdate", type: "mutation" as const };
    expect(() =>
      refuseWithheld(key, access, "kits:manage", "vault", call),
    ).toThrowError(expect.objectContaining({ code: "FORBIDDEN" }));
    expect(securityLog).toHaveBeenCalledWith(
      "warn",
      "access.deny",
      expect.objectContaining({
        agentId: "vault",
        reason: "restrictedSignedInOnly",
      }),
    );
    expect(() =>
      refuseWithheld(key, access, "kits:manage", ["triage"], call),
    ).not.toThrow();
    const signedInAccess = await decide(
      signedIn("ada"),
      "kits:manage",
      { on: "account" },
      mutation,
    );
    expect(() =>
      refuseWithheld(
        signedIn("ada"),
        signedInAccess,
        "kits:manage",
        "vault",
        call,
      ),
    ).not.toThrow();
  });
});
