// TEST_OVERVIEW: an access entry that manages Agents may name Agent Permissions, and then stands for those permissions alone on the Agents it reaches. A change to one Agent's own resource, here a schedule, lets such a key through only when an entry names the permission for the Agent the change acts on, and runs it bound to that one Agent. The entry answers nothing else: no need for an area and an action, no other permission, no other Agent. Keys that hold no such entry are answered as before.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  accessEntrySchema,
  entryLabel,
  narrowestReach,
  type AccessEntry,
  type ApiContext,
  type UserIdentity,
} from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import { createActOnAgent } from "../../apps/api-server/trpc/act-on-agent.js";
import { createAgentTargetResolver } from "../../apps/api-server/trpc/agent-target.js";
import { configureLogger } from "../../core/logger.js";

const SCHEDULES: Record<string, { agentId: string }> = {
  "sched-bot": { agentId: "bot" },
  "sched-bot-2": { agentId: "bot" },
  "sched-other": { agentId: "other" },
};

const resolveTarget = createAgentTargetResolver({
  schedules: { getById: async (id) => SCHEDULES[id] ?? null },
  egressRules: {
    getById: async (id) => (id === "rule-bot" ? { agentId: "bot" } : null),
  },
  environments: { get: async () => null },
  approvals: { getPending: async () => null },
});

const key = (access: AccessEntry[]): UserIdentity => ({
  sub: "alice",
  preferredUsername: "alice",
  scopes: [],
  agentIds: narrowestReach(access),
  access,
  keyId: "key-1",
  actingAgent: "bot",
});

const SCHEDULES_ON_BOT: AccessEntry = {
  area: "agents",
  action: "manage",
  reach: ["bot"],
  permissions: ["schedules"],
};

function world(user: UserIdentity) {
  const ran: { call: string; reach: UserIdentity["agentIds"] }[] = [];
  const contextFor = (identity: UserIdentity): ApiContext => {
    const did =
      (call: string, answer: unknown = undefined) =>
      async () => {
        ran.push({ call, reach: identity.agentIds });
        return answer;
      };
    const ctx = {
      user: identity,
      schedules: {
        runNow: vi.fn(did("schedules.runNow", { queued: true })),
        delete: vi.fn(did("schedules.delete")),
        clearSessionChoices: vi.fn(did("schedules.clearSessionChoices", true)),
        list: vi.fn(did("schedules.list", [])),
      },
      agents: { delete: vi.fn(did("agents.delete")) },
      egressRules: { revoke: vi.fn(did("egressRules.revoke")) },
      withReach: (agentIds: UserIdentity["agentIds"]) =>
        contextFor({ ...identity, agentIds }),
    } as unknown as ApiContext;
    Object.assign(ctx, {
      actOnAgent: createActOnAgent({
        user: identity,
        self: () => ctx,
        agentOfTarget: resolveTarget,
        editorStanding: async () => null,
        contextFor,
      }),
    });
    markTermsProven(ctx);
    return ctx;
  };
  return { caller: appRouter.createCaller(contextFor(user)), ran };
}

let logLines: string[] = [];
beforeEach(() => {
  logLines = [];
  configureLogger({ level: "info", write: (line) => logLines.push(line) });
});
afterEach(() => configureLogger({ level: "info" }));

const audit = () =>
  logLines
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((entry) => entry.msg === "agent.key_act");

const NO_PERMISSION = {
  code: "FORBIDDEN",
  message: "This key does not hold the schedules permission on that agent.",
};

describe("a key whose entry names the schedules permission for one Agent", () => {
  // TEST_SCENARIO: the key runs a schedule of that Agent now. The call runs once, in a context that reaches that Agent and no other, and the security log names the Agent that acted, its owner, the permission and the procedure.
  it("changes a schedule of that Agent, bound to it", async () => {
    const { caller, ran } = world(key([SCHEDULES_ON_BOT]));
    await caller.schedules.runNow({ id: "sched-bot" });
    expect(ran).toEqual([{ call: "schedules.runNow", reach: ["bot"] }]);
    expect(audit()).toEqual([
      expect.objectContaining({
        actor: "bot",
        actorKind: "agent",
        agentId: "bot",
        decision: "allow",
        detail: {
          ownerSub: "alice",
          permission: "schedules",
          procedure: "schedules.runNow",
        },
      }),
    ]);
  });

  // TEST_SCENARIO: the same key names a schedule of another Agent of its owner. The call is refused before any service runs, and the refusal is in the security log.
  it("is refused a schedule of another Agent", async () => {
    const { caller, ran } = world(key([SCHEDULES_ON_BOT]));
    await expect(
      caller.schedules.delete({ id: "sched-other" }),
    ).rejects.toMatchObject(NO_PERMISSION);
    expect(ran).toEqual([]);
    expect(audit()).toEqual([
      expect.objectContaining({ agentId: "other", decision: "deny" }),
    ]);
  });

  // TEST_SCENARIO: the key names a schedule that does not exist, and then schedules of two Agents in one call. Neither names one Agent, so both are refused and no service runs.
  it("is refused when the input names no one Agent", async () => {
    const { caller, ran } = world(key([SCHEDULES_ON_BOT]));
    await expect(
      caller.schedules.runNow({ id: "sched-gone" }),
    ).rejects.toMatchObject(NO_PERMISSION);
    await expect(
      caller.schedules.clearSessionChoices({
        ids: ["sched-bot", "sched-other"],
      }),
    ).rejects.toMatchObject(NO_PERMISSION);
    await caller.schedules.clearSessionChoices({
      ids: ["sched-bot", "sched-bot-2"],
    });
    expect(ran).toEqual([
      { call: "schedules.clearSessionChoices", reach: ["bot"] },
      { call: "schedules.clearSessionChoices", reach: ["bot"] },
    ]);
  });

  // TEST_SCENARIO: the entry stands for the schedules permission alone. The key deletes no Agent, reads none, and changes no network rule of the Agent it reaches: a procedure that needs an area and an action finds no entry, and one that manages every Agent refuses it as it refuses any key that does not.
  it("holds nothing but that permission", async () => {
    const { caller, ran } = world(key([SCHEDULES_ON_BOT]));
    await expect(caller.agents.delete({ id: "bot" })).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Requires one of: agents:manage",
    });
    await expect(
      caller.schedules.list({ agentId: "bot" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller.egressRules.revoke({ id: "rule-bot" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(ran).toEqual([]);
  });
});

describe("a key whose entry names another permission", () => {
  // TEST_SCENARIO: the entry names the skills permission for the Agent. A change to that Agent's schedule needs the schedules permission, so it is refused.
  it("is refused a change that needs a permission it does not name", async () => {
    const { caller, ran } = world(
      key([{ ...SCHEDULES_ON_BOT, permissions: ["skills"] }]),
    );
    await expect(
      caller.schedules.runNow({ id: "sched-bot" }),
    ).rejects.toMatchObject(NO_PERMISSION);
    expect(ran).toEqual([]);
  });
});

describe("a key that holds no entry with permissions", () => {
  // TEST_SCENARIO: a key that manages one named Agent, with no permissions named, is refused a change to that Agent's schedule with the same message as before this gate, and a key that manages every Agent makes the change as itself, in its own reach.
  it("is answered as before", async () => {
    const bound = world(
      key([{ area: "agents", action: "manage", reach: ["bot"] }]),
    );
    await expect(
      bound.caller.schedules.runNow({ id: "sched-bot" }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("requires an unrestricted"),
    });
    expect(bound.ran).toEqual([]);
    const every = world(
      key([{ area: "agents", action: "manage", reach: "all" }]),
    );
    await every.caller.schedules.runNow({ id: "sched-other" });
    expect(every.ran).toEqual([{ call: "schedules.runNow", reach: "*" }]);
    expect(audit()).toEqual([]);
  });
});

describe("an entry that names permissions", () => {
  // TEST_SCENARIO: beside entries that read and operate, an entry with permissions takes no part in the one binding a key is reduced to, and prints as its scope and its permissions. Only an entry that manages Agents may name them.
  it("is its permissions and no more", () => {
    expect(
      narrowestReach([
        { area: "agents", action: "read", reach: ["bot"] },
        { ...SCHEDULES_ON_BOT, reach: ["bot", "helper"] },
      ]),
    ).toEqual(["bot"]);
    expect(narrowestReach([SCHEDULES_ON_BOT])).toEqual([]);
    expect(entryLabel(SCHEDULES_ON_BOT)).toBe("agents:manage[schedules]");
    expect(accessEntrySchema.safeParse(SCHEDULES_ON_BOT).success).toBe(true);
    expect(
      accessEntrySchema.safeParse({ ...SCHEDULES_ON_BOT, action: "read" })
        .success,
    ).toBe(false);
    expect(
      accessEntrySchema.safeParse({ ...SCHEDULES_ON_BOT, permissions: [] })
        .success,
    ).toBe(false);
  });
});
