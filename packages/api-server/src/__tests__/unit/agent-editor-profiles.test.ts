// TEST_OVERVIEW: The profile set an agent can reference is its owner's. A call made from an agent re-binds the Agent's owner as the acting user, so an Agent Editor whose list holds `profiles:read` lists the owner's profiles and the reference it picks resolves against the owner's set, which no list every editor holds today names; the editor's own profiles are never the ones a shared agent sees, and an editor's model catalog holds the agent's grants alone.
import { describe, expect, it, vi } from "vitest";
import type { ApiContext, Scope, UserIdentity } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { AGENT_KEY_NOT_HERE, markTermsProven } from "api-server-api/trpc";
import { AGENT_KEY_SCOPES } from "api-server-api/scopes";
import {
  createAcrossAgents,
  createActOnAgent,
} from "../../apps/api-server/trpc/act-on-agent.js";
import { createAgentTargetResolver } from "../../apps/api-server/trpc/agent-target.js";

const OWNER = "alice";
const EDITOR_EMAIL = "bob@example.com";
const AGENT = "alice-bot";

const EDITS: Scope[] = ["profiles:read", "settings:manage", "connections:read"];

const person = (sub: string, email: string): UserIdentity => ({
  sub,
  preferredUsername: sub,
  holder: { kind: "person" },
  agentIds: "*",
  email,
  emailVerified: true,
});

const BOB = person("bob", EDITOR_EMAIL);

/* UNIT_BOUNDARY_DESCRIPTION: the owner's Agent key for one Agent, holding every scope an Agent key may hold on it. */
const agentKeyOf = (agentId: string): UserIdentity => ({
  sub: OWNER,
  preferredUsername: OWNER,
  holder: {
    kind: "agentKey",
    agentId,
    itself: AGENT_KEY_SCOPES.itself,
    subAgents: [],
  },
  agentIds: [agentId],
  keyId: `key-${agentId}`,
});

const resolveTarget = createAgentTargetResolver({
  schedules: { getById: async () => null },
  egressRules: { getById: async () => null },
  environments: { get: async () => null },
  approvals: { getPending: async () => null },
  artifacts: { getById: async () => null },
});

const editorOf: Record<string, string[]> = { [AGENT]: [EDITOR_EMAIL] };
let editorScopes: readonly Scope[] = EDITS;

async function standing(
  agentId: string,
  caller: { sub: string; editorEmail: string },
) {
  if (caller.sub === OWNER) return null;
  if (!(editorOf[agentId] ?? []).includes(caller.editorEmail)) return null;
  return { ownerSub: OWNER, scopes: editorScopes };
}

const PROFILE = {
  id: "profile-owner",
  name: "Default",
  harness: "claude-code",
  providerTemplate: "curve-bender-deployment",
  model: "cb/rits/deepseek-ai/DeepSeek-V4.1-Flash-1017",
  subagent: null,
  settings: {},
  createdAt: "2026-10-20T00:00:00.000Z",
  updatedAt: "2026-10-20T00:00:00.000Z",
  usage: { agents: 1, channels: 0, schedules: 0 },
  availability: null,
};

function world(user: UserIdentity) {
  const madeFor: UserIdentity[] = [];
  const ownerProfiles = {
    list: vi.fn(async () => [PROFILE]),
    usage: vi.fn(async () => ({ agents: [], channels: [], schedules: [] })),
    create: vi.fn(async () => PROFILE),
    update: vi.fn(async () => ({ profile: PROFILE, rejected: [] })),
    delete: vi.fn(async () => undefined),
  };
  const ownProfiles = {
    newAgentDefault: vi.fn(async () => ({
      profileId: null,
      pair: null,
      base: null,
    })),
    setNewAgentDefault: vi.fn(async () => undefined),
    list: vi.fn(async () => [{ ...PROFILE, id: "profile-editor" }]),
    usage: vi.fn(async () => ({ agents: [], channels: [], schedules: [] })),
    create: vi.fn(async () => PROFILE),
    update: vi.fn(async () => ({ profile: PROFILE, rejected: [] })),
    delete: vi.fn(async () => undefined),
  };
  const catalogFor: (string | undefined)[] = [];
  const connections = {
    modelCatalog: vi.fn(async (agentId?: string) => {
      catalogFor.push(agentId);
      return {
        defaultHarness: "pi",
        modelRouter: true,
        harnesses: [],
        providers: [],
      };
    }),
  };
  const agents = { isOwned: async (id: string) => id === AGENT };
  const ownerCtx = {
    profiles: ownerProfiles,
    connections,
    agents,
  } as unknown as ApiContext;
  const ctx = {
    profiles: ownProfiles,
    connections,
    agents,
    user,
    actOnAgent: createActOnAgent({
      user,
      self: () => ctx,
      agentOfTarget: resolveTarget,
      editorStanding: standing,
      subAgentParent: async () => null,
      contextFor: (identity) => {
        madeFor.push(identity);
        return { ...ownerCtx, user: identity };
      },
    }),
    acrossAgents: createAcrossAgents({
      user,
      self: () => ctx,
      contextFor: (identity) => {
        madeFor.push(identity);
        return { ...ownerCtx, user: identity };
      },
      subAgentsOf: async () => [],
    }),
  } as unknown as ApiContext;
  markTermsProven(ctx);
  return {
    caller: appRouter.createCaller(ctx),
    madeFor,
    ownerProfiles,
    ownProfiles,
    catalogFor,
  };
}

describe("an Agent Editor and the profile set", () => {
  /** TEST_SCENARIO: The picker asks for one agent's profiles. The editor gets
   * the owner's set, in a context bound to that agent and naming the editor,
   * and their own set is never read. */
  it("lists the owner's profiles for the agent the editor edits", async () => {
    const w = world(BOB);
    const listed = await w.caller.profiles.list({ agentId: AGENT });
    expect(listed.map((profile) => profile.id)).toEqual(["profile-owner"]);
    expect(w.ownerProfiles.list).toHaveBeenCalledWith({ agentId: AGENT });
    expect(w.ownProfiles.list).not.toHaveBeenCalled();
    expect(w.madeFor).toEqual([
      expect.objectContaining({
        sub: OWNER,
        agentIds: [AGENT],
        actingEditor: "bob",
      }),
    ]);
  });

  /** TEST_SCENARIO: An editor who does not hold `settings:manage` is refused, and
   * no profile set is asked at all. */
  it("refuses an editor who may not change settings", async () => {
    editorScopes = ["profiles:read"];
    const w = world(BOB);
    await expect(
      w.caller.profiles.create({
        name: "Fast review",
        harness: "claude-code",
        providerTemplate: "anthropic",
        model: "anthropic/claude-sonnet-5-5",
        agentId: AGENT,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(w.ownerProfiles.create).not.toHaveBeenCalled();
    expect(w.ownProfiles.create).not.toHaveBeenCalled();
    editorScopes = EDITS;
  });

  /** TEST_SCENARIO: With no agent named, nothing is re-bound: an editor's own
   * profile list is theirs, as Settings shows it. */
  it("keeps the editor's own set for a list that names no agent", async () => {
    const w = world(BOB);
    const listed = await w.caller.profiles.list();
    expect(listed.map((profile) => profile.id)).toEqual(["profile-editor"]);
    expect(w.madeFor).toEqual([]);
  });

  /** TEST_SCENARIO: The default for new agents spans every agent of its
   * owner, so a key bound to some agents neither reads nor sets it, and an
   * person or an owner key reads and sets their own, never another owner's; an Agent key never does. */
  it("keeps the default for new agents to a caller's own account", async () => {
    const bound = world(agentKeyOf(AGENT));
    await expect(bound.caller.profiles.newAgentDefault()).rejects.toThrow(
      AGENT_KEY_NOT_HERE,
    );
    await expect(
      bound.caller.profiles.setNewAgentDefault({ profileId: "profile-editor" }),
    ).rejects.toThrow(AGENT_KEY_NOT_HERE);
    expect(bound.ownProfiles.newAgentDefault).not.toHaveBeenCalled();
    const own = world(BOB);
    await own.caller.profiles.newAgentDefault();
    await own.caller.profiles.setNewAgentDefault({
      profileId: "profile-editor",
    });
    expect(own.ownProfiles.setNewAgentDefault).toHaveBeenCalledWith({
      profileId: "profile-editor",
    });
    expect(own.madeFor).toEqual([]);
  });

  /** TEST_SCENARIO: Through a shared agent an editor may read the owner's
   * profiles and reference them, and nothing else: saving, renaming and
   * deleting are refused, and no set is asked. */
  it.each([
    {
      procedure: "create",
      call: (c: ReturnType<typeof world>["caller"]) =>
        c.profiles.create({
          name: "Fast review",
          harness: "claude-code",
          providerTemplate: "anthropic",
          model: "anthropic/claude-sonnet-5-5",
          agentId: AGENT,
        }),
    },
    {
      procedure: "update",
      call: (c: ReturnType<typeof world>["caller"]) =>
        c.profiles.update({ id: "profile-owner", agentId: AGENT, name: "x" }),
    },
    {
      procedure: "delete",
      call: (c: ReturnType<typeof world>["caller"]) =>
        c.profiles.delete({ id: "profile-owner", agentId: AGENT }),
    },
  ])(
    "refuses an editor's $procedure through the shared agent",
    async ({ call }) => {
      const w = world(BOB);
      await expect(call(w.caller)).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: expect.stringContaining("Only the agent's owner"),
      });
      expect(w.ownerProfiles.create).not.toHaveBeenCalled();
      expect(w.ownerProfiles.update).not.toHaveBeenCalled();
      expect(w.ownerProfiles.delete).not.toHaveBeenCalled();
      expect(w.ownProfiles.create).not.toHaveBeenCalled();
      expect(w.ownProfiles.update).not.toHaveBeenCalled();
      expect(w.ownProfiles.delete).not.toHaveBeenCalled();
    },
  );

  /** TEST_SCENARIO: The owner saving from a chat passes the agent too, and the
   * write is theirs: no re-binding, no refusal. */
  it("lets the owner save from a chat of their own agent", async () => {
    const w = world(person(OWNER, "alice@example.com"));
    await w.caller.profiles.create({
      name: "Fast review",
      harness: "claude-code",
      providerTemplate: "anthropic",
      model: "anthropic/claude-sonnet-5-5",
      agentId: AGENT,
    });
    expect(w.ownProfiles.create).toHaveBeenCalled();
    expect(w.madeFor).toEqual([]);
  });

  /** TEST_SCENARIO: An owner's Agent key for another agent may not read
   * this agent's profiles or a profile's usage through it, and no set is
   * asked. */
  it.each(["list", "usage"] as const)(
    "refuses the %s to the key of another agent",
    async (procedure) => {
      const w = world(agentKeyOf("other-bot"));
      await expect(
        procedure === "list"
          ? w.caller.profiles.list({ agentId: AGENT })
          : w.caller.profiles.usage({ id: "profile-owner", agentId: AGENT }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(w.ownProfiles.list).not.toHaveBeenCalled();
      expect(w.ownProfiles.usage).not.toHaveBeenCalled();
    },
  );

  /** TEST_SCENARIO: an agent's picker may list its owner's providers the
   * agent is not connected to, but only for the owner signed in: the catalog
   * of an editor whose list holds `connections:read`, and an Agent key's,
   * keep the agent's own grants. */
  it("lists unattached providers to the owner alone", async () => {
    const asOwner = world(person(OWNER, "alice@example.com"));
    await asOwner.caller.connections.agentCatalog({
      agentId: AGENT,
      unattached: true,
    });
    const asEditor = world(BOB);
    await asEditor.caller.connections.agentCatalog({
      agentId: AGENT,
      unattached: true,
    });
    const asBoundKey = world(agentKeyOf(AGENT));
    await asBoundKey.caller.connections.agentCatalog({
      agentId: AGENT,
      unattached: true,
    });
    expect([
      ...asOwner.catalogFor,
      ...asEditor.catalogFor,
      ...asBoundKey.catalogFor,
    ]).toEqual([undefined, AGENT, AGENT]);
  });
});
