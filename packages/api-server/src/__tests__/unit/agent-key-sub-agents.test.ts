// TEST_OVERVIEW: an Agent whose own key manages the Agents it created makes sub-agents with it, as `dam agent create` does. A sub-agent is recorded as its creator's child, created with its key, holds only Connections its creator holds and follows the creator's egress, gets no provider or Secret of the owner's that the create does not name, and is swept once it has slept a week at most. The same key deletes only the sub-agents in its reach, and deleting an Agent deletes them with it, as the platform.
import { describe, expect, it, vi } from "vitest";
import type { AccessEntry, ApiContext, UserIdentity } from "api-server-api";
import { narrowestReach } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import { parseInfraAgent } from "../../modules/agents/infrastructure/agent-mappers.js";
import {
  createSubAgentCascade,
  SUB_AGENT_CASCADE_ACTOR,
} from "../../modules/agents/services/sub-agent-cascade.js";
import { callerContext } from "../helpers/caller-context.js";

const OWNER = "owner-1";
const WEEK = 7 * 24 * 60 * 60 * 1000;

const KEY_OF_CREATOR_OF_SUB_AGENT_1: AccessEntry[] = [
  { area: "agents", action: "read", reach: ["bot"] },
  { area: "agents", action: "read", reach: ["sub-agent-1"] },
  { area: "agents", action: "manage", reach: ["sub-agent-1"] },
];

function calling(
  access: AccessEntry[] | null,
  fields: Partial<UserIdentity> = {},
) {
  const create = vi.fn(async (input: { name: string }) =>
    parseInfraAgent({
      metadata: {
        name: "sub-agent-2",
        labels: { "agent-platform.ai/owner": OWNER },
      },
      spec: { displayName: input.name, image: "example.com/agent:latest" },
    }),
  );
  const remove = vi.fn(async () => {});
  const contextOf = (user: UserIdentity): ApiContext => {
    const ctx = callerContext({
      user,
      withReach: (agentIds: UserIdentity["agentIds"]) =>
        contextOf({ ...user, agentIds }),
      agents: { create, delete: remove },
      connections: {
        getAgentConnections: async (agentId: string) => ({
          connections:
            agentId === "bot"
              ? [{ connectionId: "github" }, { connectionId: "anthropic" }]
              : [],
        }),
      },
    } as unknown as Partial<ApiContext>);
    markTermsProven(ctx);
    return ctx;
  };
  const caller = appRouter.createCaller(
    contextOf({
      sub: OWNER,
      preferredUsername: OWNER,
      scopes: access === null ? ["agents:read", "agents:manage"] : [],
      agentIds: access === null ? "*" : narrowestReach(access),
      ...(access === null ? {} : { access }),
      keyId: "key-1",
      actingAgent: "bot",
      ...fields,
    }),
  );
  return { caller, create, remove };
}

describe("a sub-agent an Agent creates with its own key", () => {
  // TEST_SCENARIO: the creator asks for a sub-agent holding a Connection it holds, with its provider, for two weeks. The sub-agent is created as the creator's child: Connections a subset of the creator's, egress the creator's, no provider picked for it, and swept once it has slept a week.
  it("belongs to its creator, with no more than the creator holds", async () => {
    const { caller, create } = calling(KEY_OF_CREATOR_OF_SUB_AGENT_1);
    await caller.agents.create({
      name: "sub-agent",
      connectionIds: ["github"],
      providerConnectionId: "anthropic",
      lifetimeMs: 2 * WEEK,
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionIds: ["github"],
        providerConnectionId: "anthropic",
        inheritance: {
          parentAgentId: "bot",
          connectionsFrom: "subset",
          egressFrom: "parent",
          createdWithKey: true,
        },
        noDefaultProvider: true,
        sweepable: true,
        lifetimeMs: WEEK,
      }),
    );
  });

  // TEST_SCENARIO: an Agent with no sub-agent yet holds the manage entry with an empty reach. It creates its first sub-agent, which keeps the shorter lifetime it asked for, none included: deleted as soon as it sleeps.
  it("is the first one, with the lifetime it asked for", async () => {
    const { caller, create } = calling([
      { area: "agents", action: "read", reach: ["bot"] },
      { area: "agents", action: "manage", reach: [] },
    ]);
    await caller.agents.create({ name: "sub-agent", lifetimeMs: 60_000 });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ lifetimeMs: 60_000, sweepable: true }),
    );
    await caller.agents.create({ name: "sub-agent", lifetimeMs: 0 });
    expect(create).toHaveBeenLastCalledWith(
      expect.objectContaining({ lifetimeMs: 0 }),
    );
  });

  // TEST_SCENARIO: the create names a Connection, a provider or a Secret the creator does not hold. Each is refused before anything is created.
  it.each([
    { label: "a Connection", input: { connectionIds: ["slack"] } },
    { label: "a provider", input: { providerConnectionId: "openai" } },
    { label: "a Secret", input: { secretRef: "mine" } },
  ])("is refused $label the creator does not hold", async ({ input }) => {
    const { caller, create } = calling(KEY_OF_CREATOR_OF_SUB_AGENT_1);
    await expect(
      caller.agents.create({ name: "sub-agent", ...input }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(create).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: a key that manages one agent but is no Agent's own key has no creator to give a sub-agent to, so its create is refused.
  it("needs an Agent's own key", async () => {
    const { caller, create } = calling(KEY_OF_CREATOR_OF_SUB_AGENT_1, {
      actingAgent: undefined,
    });
    await expect(
      caller.agents.create({ name: "sub-agent" }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Only an agent's own key creates a sub-agent.",
    });
    expect(create).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: a key that manages every Agent creates as before: the create is passed on as it was asked.
  it("leaves a create that reaches every Agent as it was", async () => {
    const { caller, create } = calling(null);
    await caller.agents.create({ name: "plain", lifetimeMs: 2 * WEEK });
    expect(create).toHaveBeenCalledWith({
      name: "plain",
      lifetimeMs: 2 * WEEK,
    });
  });
});

describe("deleting with a key that manages sub-agents", () => {
  // TEST_SCENARIO: the creator's key deletes its sub-agent, and is refused the delete of itself and of another Agent, which its manage entry does not reach.
  it("reaches only its sub-agents", async () => {
    const { caller, remove } = calling(KEY_OF_CREATOR_OF_SUB_AGENT_1);
    await caller.agents.delete({ id: "sub-agent-1" });
    expect(remove).toHaveBeenCalledWith("sub-agent-1");
    for (const id of ["bot", "other"])
      await expect(caller.agents.delete({ id })).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: `API key is not bound to agent ${id}`,
      });
    expect(remove).toHaveBeenCalledOnce();
  });
});

describe("deleting an Agent", () => {
  function cascade(
    created: Record<string, string[]>,
    owners: Record<string, string | null>,
    failing: string[] = [],
  ) {
    const deleted: { id: string; as: string; owner: string }[] = [];
    const forgotten: string[] = [];
    const run: (parentAgentId: string) => Promise<void> = createSubAgentCascade(
      {
        subAgentsCreatedBy: async (id) => created[id] ?? [],
        forget: async (id) => {
          forgotten.push(id);
        },
        ownerOf: async (id) => owners[id] ?? null,
        agentsFor: (owner, as) => ({
          delete: async (id) => {
            if (failing.includes(id)) throw new Error("the cluster said no");
            deleted.push({ id, as: as.actor, owner });
            await run(id);
          },
        }),
      },
    );
    return { run, deleted, forgotten };
  }

  // TEST_SCENARIO: a deleted Agent created two sub-agents, one of which created a sub-agent of its own. All three are deleted through their owner's Agents service, as the platform's cascade rather than a person.
  it("deletes its sub-agents, and theirs, as the platform", async () => {
    const { run, deleted } = cascade(
      { bot: ["sub-agent-1", "sub-agent-2"], "sub-agent-1": ["sub-agent-1a"] },
      { "sub-agent-1": OWNER, "sub-agent-2": OWNER, "sub-agent-1a": OWNER },
    );
    await run("bot");
    expect(deleted).toEqual(
      ["sub-agent-1", "sub-agent-1a", "sub-agent-2"].map((id) => ({
        id,
        as: SUB_AGENT_CASCADE_ACTOR.actor,
        owner: OWNER,
      })),
    );
  });

  // TEST_SCENARIO: one sub-agent's Agent is already gone, so only its inheritance record is left and is dropped. Another fails to delete: the rest still go, and the failure is reported, so the orphan sweep tries again.
  it("drops what is gone and keeps going past a failure", async () => {
    const { run, deleted, forgotten } = cascade(
      { bot: ["gone", "stuck", "sub-agent-2"] },
      { gone: null, stuck: OWNER, "sub-agent-2": OWNER },
      ["stuck"],
    );
    await expect(run("bot")).rejects.toThrow(
      "sub-agents of bot not deleted: stuck: the cluster said no",
    );
    expect(forgotten).toEqual(["gone"]);
    expect(deleted.map((d) => d.id)).toEqual(["sub-agent-2"]);
  });
});
