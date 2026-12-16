// TEST_OVERVIEW: The profile set an Agent can reference is its owner's, and only the owner changes it. An Agent Editor reads a Shared Agent's profiles and model catalog, as the Agent itself does, and a profile write is decided in the editor's own account, never the owner's; a key bound to one Agent proves that Agent, which reads its own profiles but never another Agent's, never the owner's default for new agents, and never the providers it is not connected to.
import { describe, expect, it, vi } from "vitest";
import { ROLES, type Authenticated } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import {
  callerContext,
  agentKeyCaller,
  signedIn,
} from "../helpers/caller-context.js";

const OWNER = "alice";
const EDITOR_EMAIL = "bob@example.com";
const AGENT = "alice-bot";

const ALICE = signedIn(OWNER, { email: "alice@example.com" });
const BOB = signedIn("bob", { email: EDITOR_EMAIL });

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

function world(caller: Authenticated) {
  const profiles = {
    newAgentDefault: vi.fn(async () => ({
      profileId: null,
      pair: null,
      base: null,
    })),
    setNewAgentDefault: vi.fn(async () => undefined),
    list: vi.fn(async () => [PROFILE]),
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
  const agents = { isOwned: async () => true, get: async () => null };
  const ctx = callerContext({ profiles, connections, agents }, caller, {
    ownerOf: (agentId) =>
      agentId === AGENT || agentId === "other-bot" ? OWNER : null,
    editors: { [AGENT]: [EDITOR_EMAIL] },
  });
  markTermsProven(ctx);
  return { caller: appRouter.createCaller(ctx), profiles, catalogFor };
}

const create = (c: ReturnType<typeof world>["caller"]) =>
  c.profiles.create({
    name: "Fast review",
    harness: "claude-code",
    providerTemplate: "anthropic",
    model: "anthropic/claude-sonnet-5-5",
    agentId: AGENT,
  });

describe("an Agent Editor and the profile set", () => {
  // TEST_SCENARIO: The picker asks for one Shared Agent's profiles. The editor reads them through the Agent, as the Agent itself does, and the set asked is the one of that Agent.
  it("lets an editor read the profiles of the agent", async () => {
    const w = world(BOB);
    await expect(
      w.caller.profiles.list({ agentId: AGENT }),
    ).resolves.toMatchObject([{ id: PROFILE.id, name: PROFILE.name }]);
    expect(w.profiles.list).toHaveBeenCalled();
  });

  // TEST_SCENARIO: an editor reads a Shared Agent's model catalog, as the Agent itself does: the catalog of that one Agent's Connections, and no other.
  it("lets an editor read the agent's model catalog", async () => {
    const w = world(BOB);
    await w.caller.connections.agentCatalog({
      agentId: AGENT,
      unattached: true,
    });
    expect(w.catalogFor).toEqual([AGENT]);
  });
});

describe("the owner and the agent's own key", () => {
  // TEST_SCENARIO: The owner saving from a chat passes the agent too, and the write is theirs.
  it("lets the owner save from a chat of their own agent", async () => {
    const w = world(ALICE);
    await create(w.caller);
    expect(w.profiles.create).toHaveBeenCalled();
  });

  // TEST_SCENARIO: The default for new agents spans every agent of its owner, so a key bound to one agent neither reads nor sets it, and the owner reads and sets their own.
  it("keeps the default for new agents to the owner", async () => {
    const bound = world(
      agentKeyCaller(AGENT, ROLES.agent, { ownerSub: OWNER }),
    );
    await expect(bound.caller.profiles.newAgentDefault()).rejects.toMatchObject(
      {
        code: "FORBIDDEN",
      },
    );
    await expect(
      bound.caller.profiles.setNewAgentDefault({ profileId: "profile-owner" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(bound.profiles.newAgentDefault).not.toHaveBeenCalled();
    expect(bound.profiles.setNewAgentDefault).not.toHaveBeenCalled();

    const own = world(ALICE);
    await own.caller.profiles.newAgentDefault();
    await own.caller.profiles.setNewAgentDefault({
      profileId: "profile-owner",
    });
    expect(own.profiles.setNewAgentDefault).toHaveBeenCalledWith({
      profileId: "profile-owner",
    });
  });

  // TEST_SCENARIO: A key bound to another agent proves that agent, which holds no role on this one: listing this agent's profiles or a profile's usage through it answers not found, and no set is asked.
  it.each(["list", "usage"] as const)(
    "answers not found to the %s of a key bound to another agent",
    async (procedure) => {
      const w = world(
        agentKeyCaller("other-bot", ROLES.agent, { ownerSub: OWNER }),
      );
      await expect(
        procedure === "list"
          ? w.caller.profiles.list({ agentId: AGENT })
          : w.caller.profiles.usage({ id: "profile-owner", agentId: AGENT }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(w.profiles.list).not.toHaveBeenCalled();
      expect(w.profiles.usage).not.toHaveBeenCalled();
    },
  );

  // TEST_SCENARIO: an agent's picker may list its owner's providers the agent is not connected to, but only for the owner: the agent's own key keeps its own grants.
  it("lists unattached providers to the owner alone", async () => {
    const asOwner = world(ALICE);
    await asOwner.caller.connections.agentCatalog({
      agentId: AGENT,
      unattached: true,
    });
    const asBoundKey = world(
      agentKeyCaller(AGENT, ROLES.agent, { ownerSub: OWNER }),
    );
    await asBoundKey.caller.connections.agentCatalog({
      agentId: AGENT,
      unattached: true,
    });
    expect([...asOwner.catalogFor, ...asBoundKey.catalogFor]).toEqual([
      undefined,
      AGENT,
    ]);
  });
});
