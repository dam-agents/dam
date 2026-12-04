// TEST_OVERVIEW: an owner picks one of the fixed avatar characters for an agent at create or later in its settings, or clears the choice. The choice travels on the Agent's spec, so the UI and Slack show the same character, and renaming the agent keeps it. An agent with no choice shows the character picked from its owner and name, and a rename stores that character so the avatar stays.
import { avatarCharacter } from "api-server-api/avatar/svg";
import { agentUpdateInputSchema, toAgentView } from "api-server-api";
import { describe, expect, it, vi } from "vitest";
import { createAgentsService } from "../../modules/agents/services/agents-service.js";
import { parseInfraAgent } from "../../modules/agents/infrastructure/agent-mappers.js";

type AgentsDeps = Parameters<typeof createAgentsService>[0];

function unused<T extends object>(fields: Partial<T> = {}): T {
  return new Proxy(fields, {
    get(target, key) {
      if (key in target) return Reflect.get(target, key);
      throw new Error(`Unexpected dependency: ${String(key)}`);
    },
  }) as T;
}

function setup(stored: { avatar?: string } = {}) {
  const patchSpec = vi.fn(
    async (
      id: string,
      owner: string | undefined,
      patch: Record<string, unknown>,
    ) =>
      parseInfraAgent({
        metadata: {
          name: id,
          labels: { "agent-platform.ai/owner": owner ?? "owner-1" },
        },
        spec: {
          name: "test-agent",
          image: "example.com/agent:latest",
          ...patch,
        },
      }),
  );
  const persist = vi.fn(
    async (spec: Record<string, unknown>, owner: string, id: string) =>
      parseInfraAgent({
        metadata: { name: id, labels: { "agent-platform.ai/owner": owner } },
        spec,
      }),
  );
  const agents = createAgentsService({
    owner: "owner-1",
    actor: "owner-1",
    repo: unused<AgentsDeps["repo"]>({
      list: async () => [],
      get: async (id) =>
        parseInfraAgent({
          metadata: {
            name: id,
            labels: { "agent-platform.ai/owner": "owner-1" },
          },
          spec: {
            name: "test-agent",
            image: "example.com/agent:latest",
            ...stored,
          },
        }),
      create: persist,
      updateSpec: patchSpec,
    }),
    agentEnvRepo: unused<AgentsDeps["agentEnvRepo"]>({
      replace: async () => {},
      list: async () => [],
    }),
    registrySecretPort: unused(),
    secretRefs: unused(),
    agentDefaultLimits: { cpu: "1", memory: "1Gi" },
    agentIdleTimeoutMinutes: 5,
    cleanupHooks: [],
    readTemplateSpec: async () => null,
    runtimeMutator: unused<AgentsDeps["runtimeMutator"]>({
      bump: async () => 1,
      enqueueAfterCommit: async () => {},
    }),
    contributionsProgress: unused(),
    agentServiceStatus: unused(),
    listChannelsByOwner: async () => new Map(),
    listChannelsByAgent: async () => [],
    deleteChannelByType: async () => {},
    deleteSlackChannelByAgent: async () => false,
    forgetSlackThreads: async () => 0,
    forgetAllSlackThreads: async () => {},
    unitOfWork: unused(),
    channelsTxRepo: unused(),
    resolveSlackWorkspace: async () => ({ kind: "unknown" }),
    findSlackBindings: async () => [],
    onboardingChecklists: { readMany: async () => new Map() },
    editors: unused<AgentsDeps["editors"]>(),
    editorEmail: null,
    resolveUserEmail: async () => null,
  });
  return { agents, persist, patchSpec };
}

const create = { name: "test-agent", image: "example.com/agent:latest" };

describe("an agent's chosen avatar", () => {
  // TEST_SCENARIO: the character picked on the create page is stored on the spec, and the agent view returns it.
  it("is stored at create and shown in the view", async () => {
    const { agents, persist } = setup();
    const created = await agents.create({ ...create, avatar: "lens" });
    expect(persist.mock.calls[0]![0]).toMatchObject({ avatar: "lens" });
    expect(toAgentView(created).avatar).toBe("lens");
  });

  // TEST_SCENARIO: an agent created without a choice has no field, so the UI and Slack fall back to the character picked from its owner and name; a spec that still carries a removed `emoji:` or `image:` value reads the same way in the view, on every install and store.
  it("is absent when none is chosen", async () => {
    const { agents, persist } = setup();
    const created = await agents.create(create);
    expect(persist.mock.calls[0]![0]).not.toHaveProperty("avatar");
    expect(toAgentView(created).avatar).toBeNull();
  });

  // TEST_SCENARIO: the settings picker changes the character, and a save that does not touch it leaves it alone.
  it("is changed only by an update that names it", async () => {
    const { agents, patchSpec } = setup({ avatar: "lens" });
    await agents.update({ id: "agent-1", avatar: "wave" });
    await agents.update({ id: "agent-1", name: "renamed" });
    await agents.update({ id: "agent-1", description: "notes" });
    expect(patchSpec.mock.calls[0]![2]).toEqual({ avatar: "wave" });
    expect(patchSpec.mock.calls[1]![2]).not.toHaveProperty("avatar");
    expect(patchSpec.mock.calls[2]![2]).not.toHaveProperty("avatar");
  });

  // TEST_SCENARIO: an agent with no choice shows the character picked from its owner and its name, so a rename by any client (the CLI, an API key) stores the character it showed before, and the avatar does not change under the user.
  it("is kept as shown when an agent with no choice is renamed", async () => {
    const { agents, patchSpec } = setup();
    await agents.update({ id: "agent-1", name: "renamed" });
    expect(patchSpec.mock.calls[0]![2]).toEqual({
      name: "renamed",
      avatar: avatarCharacter(undefined, "owner-1", "test-agent"),
    });
  });

  // TEST_SCENARIO: a spec that still carries a removed `emoji:` or `image:` value shows the picked character, so a rename stores that character over the value and the face stays as it was.
  it("is kept as shown when an agent with a leftover custom value is renamed", async () => {
    for (const leftover of ["emoji:🦊", `image:${"a".repeat(64)}`]) {
      const { agents, patchSpec } = setup({ avatar: leftover });
      await agents.update({ id: "agent-1", name: "renamed" });
      expect(patchSpec.mock.calls[0]![2]).toEqual({
        name: "renamed",
        avatar: avatarCharacter(undefined, "owner-1", "test-agent"),
      });
    }
  });

  // TEST_SCENARIO: `dam agent update --avatar-default` sends null; the merge patch then drops the field, so the agent shows the character picked from its owner and name again.
  it("is cleared by an update that sends null", async () => {
    const { agents, patchSpec } = setup({ avatar: "lens" });
    await agents.update({ id: "agent-1", avatar: null });
    await agents.update({ id: "agent-1", name: "renamed", avatar: null });
    expect(patchSpec.mock.calls[0]![2]).toEqual({ avatar: null });
    expect(patchSpec.mock.calls[1]![2]).toEqual({
      name: "renamed",
      avatar: null,
    });
  });
});

describe("avatarCharacter", () => {
  // TEST_SCENARIO: a stored value that is not a known character, such as one written by hand on the Agent resource, falls back to the picked character instead of breaking the avatar. So does the `emoji:` or `image:` an Agent stored while custom avatars existed, on every install, with no data migration.
  it("falls back to the picked character for an unknown value", () => {
    expect(avatarCharacter("lens", "owner-1", "a")).toBe("lens");
    expect(avatarCharacter("dragon", "owner-1", "a")).toBe(
      avatarCharacter(undefined, "owner-1", "a"),
    );
    expect(avatarCharacter("emoji:🦊", "owner-1", "a")).toBe(
      avatarCharacter(undefined, "owner-1", "a"),
    );
    expect(avatarCharacter(`image:${"a".repeat(64)}`, "owner-1", "a")).toBe(
      avatarCharacter(undefined, "owner-1", "a"),
    );
  });

  // TEST_SCENARIO: a client never sees a stored value that no character names: the view reports no choice, so the UI, the CLI and Slack all draw the picked character instead of a raw `image:<64 hex>`.
  it("reports no choice for a leftover custom value", async () => {
    for (const leftover of ["emoji:🦊", `image:${"a".repeat(64)}`]) {
      const { agents } = setup({ avatar: leftover });
      const agent = await agents.get("agent-1");
      expect(toAgentView(agent!).avatar).toBeNull();
    }
  });

  // TEST_SCENARIO: a create or an update that still carries a custom avatar value is refused rather than stored, so no new one is written; the value an Agent already carries stays on its spec untouched, and only shows as the picked character.
  it("refuses to store a custom avatar value", () => {
    expect(
      agentUpdateInputSchema.safeParse({
        id: "agent-1",
        avatar: "emoji:🦊",
      }).success,
    ).toBe(false);
    expect(
      agentUpdateInputSchema.safeParse({ id: "agent-1", avatar: "lens" })
        .success,
    ).toBe(true);
  });
});
