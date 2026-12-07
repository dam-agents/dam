// TEST_OVERVIEW: An API key bound to some Agents holds no owner-wide reach over Connections. With every credential scope a person's key has, it cannot list, create, delete or rotate the owner's Connections, and it cannot rotate the Connection that drives the install. Nor can it make the owner-wide reads: the spend status and profile list, which name the owner's Connections beyond the Agent's grants, the delegation tree and transcripts, the owner's skill library, satellites, reserved budgets, linked kits and kit updates, the Slack DM status, Getting Started progress and the security level, even for the Agent it is bound to. The metering notice, which an older Agent of the owner opens, stays closed to it, while the install's metering dates stay readable. Reading the grants of an Agent it is bound to still works, and an unrestricted key behaves as before.
import { describe, expect, it, vi } from "vitest";
import type { ApiContext } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import { callerContext } from "../helpers/caller-context.js";
import { createSpendService } from "../../modules/spend/services/spend-service.js";

type User = ApiContext["user"];

const BOUND: User = {
  sub: "owner-1",
  preferredUsername: "owner-1",
  scopes: ["credentials:read", "credentials:manage", "agents:read"],
  agentIds: ["agent-1"],
  keyId: "key-1",
} as unknown as User;

const UNRESTRICTED: User = {
  sub: "owner-1",
  preferredUsername: "owner-1",
  scopes: ["credentials:read", "credentials:manage", "agents:read"],
  agentIds: "*",
  keyId: "key-2",
} as unknown as User;

function setup(user: User) {
  const connections = {
    listAndReconcileConnections: vi.fn(async () => []),
    rotateDamConnection: vi.fn(async () => ({ id: "conn-dam" })),
    ensureDamConnection: vi.fn(async () => "conn-dam"),
    getConnection: vi.fn(async () => null),
    deleteConnection: vi.fn(async () => {}),
    updateConnection: vi.fn(async () => {}),
    createFromTemplate: vi.fn(async () => "conn-new"),
    getAgentConnections: vi.fn(async (agentId: string) => ({
      agentId,
      connections: [
        {
          connectionId: "conn-gh",
          grantedAt: "2026-01-01T00:00:00.000Z",
          preferred: true,
        },
      ],
    })),
  };
  const agents = { isOwned: vi.fn(async () => true) };
  const owner = {
    spend: { status: vi.fn(async () => ({ limits: [] })) },
    profiles: { list: vi.fn(async () => []) },
    invocationsQuery: {
      tree: vi.fn(async () => []),
      transcript: vi.fn(async () => null),
    },
    skills: {
      listSources: vi.fn(async () => []),
      getSource: vi.fn(async () => ({ id: "src-1" })),
      list: vi.fn(async () => ({
        skills: [],
        scannedAt: "2026-01-01T00:00:00.000Z",
      })),
      getSkillContent: vi.fn(async () => ({ content: "" })),
      listSets: vi.fn(async () => []),
    },
    satellites: { list: vi.fn(async () => []) },
    budgets: { reserved: vi.fn(async () => []) },
    starterKits: {
      inspect: vi.fn(async () => null),
      updates: vi.fn(async () => []),
      updateChanges: vi.fn(async () => null),
    },
    channels: { slackDm: { status: vi.fn(async () => null) } },
    gettingStarted: { progress: vi.fn(async () => null) },
    securityChecks: { level: vi.fn(async () => "standard") },
  };
  const ctx = callerContext({ connections, agents, ...owner, user });
  markTermsProven(ctx);
  return { caller: appRouter.createCaller(ctx), connections, owner };
}

describe("a key bound to some agents and the owner's connections", () => {
  // TEST_SCENARIO: a bound key holds every credential scope, yet rotating the Connection that drives the install is refused before the service runs.
  it("refuses to rotate the platform connection", async () => {
    const h = setup(BOUND);
    await expect(
      h.caller.connections.rotateDam({ id: "conn-dam" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.connections.rotateDamConnection).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the same key cannot list, read, create, change, delete or rotate any of the owner's Connections, and each refusal names the binding as the reason and runs ahead of the service.
  it("refuses every owner-wide connection operation", async () => {
    const h = setup(BOUND);
    const calls = [
      () => h.caller.connections.list(),
      () => h.caller.connections.get({ id: "conn-gh" }),
      () => h.caller.connections.createDam(),
      () => h.caller.connections.delete({ id: "conn-gh" }),
      () => h.caller.connections.rotateDam({ id: "conn-dam" }),
    ];
    for (const call of calls)
      await expect(call()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(h.caller.connections.list()).rejects.toThrow(
      /unrestricted|bound/i,
    );
    expect(h.connections.listAndReconcileConnections).not.toHaveBeenCalled();
    expect(h.connections.getConnection).not.toHaveBeenCalled();
    expect(h.connections.ensureDamConnection).not.toHaveBeenCalled();
    expect(h.connections.deleteConnection).not.toHaveBeenCalled();
    expect(h.connections.rotateDamConnection).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the grants of the Agent the key is bound to stay readable, which is what an Agent's own page and its key need.
  it("still reads the grants of the agent it is bound to", async () => {
    const h = setup(BOUND);
    const answer = await h.caller.connections.getAgentConnections({
      agentId: "agent-1",
    });
    expect(answer.agentId).toBe("agent-1");
    expect(answer.connections.map((c) => c.connectionId)).toEqual(["conn-gh"]);
    expect(h.connections.getAgentConnections).toHaveBeenCalledWith("agent-1");
  });

  // TEST_SCENARIO: an unrestricted key of the same owner keeps the reach it had, for a read and for a rotation alike.
  it("lets an unrestricted key list and rotate", async () => {
    const h = setup(UNRESTRICTED);
    await h.caller.connections.list();
    await h.caller.connections.rotateDam({ id: "conn-dam" });
    expect(h.connections.listAndReconcileConnections).toHaveBeenCalled();
    expect(h.connections.rotateDamConnection).toHaveBeenCalledWith("conn-dam");
  });

  // TEST_SCENARIO: a person signed in to the platform is not a key and keeps the owner's reach.
  it("lets a signed-in person rotate the platform connection", async () => {
    const h = setup({ ...UNRESTRICTED, keyId: undefined });
    await h.caller.connections.rotateDam({ id: "conn-dam" });
    expect(h.connections.rotateDamConnection).toHaveBeenCalledWith("conn-dam");
  });
});

type Harness = ReturnType<typeof setup>;
const AGENT = "agent-1";
const SOURCE = { sourceId: "src-1", agentId: AGENT };

const OWNER_WIDE_READS: [
  string,
  (h: Harness) => Promise<unknown>,
  (h: Harness) => unknown,
][] = [
  [
    "spend.status",
    (h) => h.caller.spend.status({ agentId: AGENT }),
    (h) => h.owner.spend.status,
  ],
  [
    "profiles.list",
    (h) => h.caller.profiles.list({ agentId: AGENT }),
    (h) => h.owner.profiles.list,
  ],
  [
    "invocations.tree",
    (h) => h.caller.invocations.tree({ driverAgentId: AGENT, ids: ["inv-1"] }),
    (h) => h.owner.invocationsQuery.tree,
  ],
  [
    "invocations.transcript",
    (h) =>
      h.caller.invocations.transcript({ driverAgentId: AGENT, id: "inv-1" }),
    (h) => h.owner.invocationsQuery.transcript,
  ],
  [
    "skills.sources.list",
    (h) => h.caller.skills.sources.list({ agentId: AGENT }),
    (h) => h.owner.skills.listSources,
  ],
  [
    "skills.list",
    (h) => h.caller.skills.list(SOURCE),
    (h) => h.owner.skills.list,
  ],
  [
    "skills.listWithScan",
    (h) => h.caller.skills.listWithScan(SOURCE),
    (h) => h.owner.skills.list,
  ],
  [
    "skills.getSkillContent",
    (h) => h.caller.skills.getSkillContent({ ...SOURCE, name: "review" }),
    (h) => h.owner.skills.getSkillContent,
  ],
  [
    "skills.sets.list",
    (h) => h.caller.skills.sets.list({ agentId: AGENT }),
    (h) => h.owner.skills.listSets,
  ],
  [
    "satellites.list",
    (h) => h.caller.satellites.list(),
    (h) => h.owner.satellites.list,
  ],
  [
    "budgets.reserved",
    (h) => h.caller.budgets.reserved(),
    (h) => h.owner.budgets.reserved,
  ],
  [
    "starterKits.inspect",
    (h) => h.caller.starterKits.inspect({ url: "https://github.com/acme/kit" }),
    (h) => h.owner.starterKits.inspect,
  ],
  [
    "starterKits.updates",
    (h) => h.caller.starterKits.updates(),
    (h) => h.owner.starterKits.updates,
  ],
  [
    "starterKits.updateChanges",
    (h) => h.caller.starterKits.updateChanges({ agentId: AGENT }),
    (h) => h.owner.starterKits.updateChanges,
  ],
  [
    "channels.slackDmStatus",
    (h) => h.caller.channels.slackDmStatus(),
    (h) => h.owner.channels.slackDm.status,
  ],
  [
    "gettingStarted.progress",
    (h) => h.caller.gettingStarted.progress(),
    (h) => h.owner.gettingStarted.progress,
  ],
  [
    "securityChecks.level",
    (h) => h.caller.securityChecks.level(),
    (h) => h.owner.securityChecks.level,
  ],
];

describe("a key bound to some agents and the owner-wide reads", () => {
  // TEST_SCENARIO: each owner-wide read is refused to a key bound to the Agent it names, before the service runs, since its answer reaches past that Agent's own grants and runs.
  it.each(OWNER_WIDE_READS)("refuses %s", async (_name, call, service) => {
    const h = setup(BOUND);
    await expect(call(h)).rejects.toThrow(/unrestricted/);
    expect(service(h)).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: an unrestricted key of the same owner still makes each read.
  it.each(OWNER_WIDE_READS)(
    "lets an unrestricted key read %s",
    async (_name, call, service) => {
      const h = setup(UNRESTRICTED);
      await call(h);
      expect(service(h)).toHaveBeenCalled();
    },
  );
});

function metering(agentBinding: readonly string[] | "*") {
  const ownedAgentCreatedBefore = vi.fn(async () => true);
  const spend = createSpendService({
    meteringStart: async () => new Date(Date.now() - 86_400_000),
    ownedAgentCreatedBefore,
    telemetryStoreOn: true,
    ownerSub: "owner-1",
    agentBinding,
  } as unknown as Parameters<typeof createSpendService>[0]);
  return { spend, ownedAgentCreatedBefore };
}

describe("a key bound to some agents and the metering notice", () => {
  // TEST_SCENARIO: the owner has an Agent older than metering and a newer one the key is bound to; the bound key reads the metering dates but no notice, and the owner's other Agents are never asked about.
  it("keeps the notice from a key bound to a newer agent", async () => {
    const m = metering([AGENT]);
    const view = await m.spend.metering();
    expect(view.noticeUntil).toBeNull();
    expect(view.startedAt).toEqual(expect.any(String));
    expect(view.earlierEstimatesUntil).not.toBeNull();
    expect(m.ownedAgentCreatedBefore).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: an unrestricted key of the same owner still gets the notice.
  it("shows the notice to an unrestricted key", async () => {
    const m = metering("*");
    expect((await m.spend.metering()).noticeUntil).not.toBeNull();
  });
});
