import { vi } from "vitest";
import { refuseUndecidableForSignedInOwner } from "./escalation.js";
import { createAgentsService } from "../../modules/agents/services/agents-service.js";
import { parseInfraAgent } from "../../modules/agents/infrastructure/agent-mappers.js";

export type AgentsDeps = Parameters<typeof createAgentsService>[0];

/* UNIT_BOUNDARY_DESCRIPTION: the table of parents held in memory, answering as the table and its guard do: one parent per sub-agent, one level in both directions, and the limit counted with the write. `rows` is the stored relationship, by the sub-agent's id. */
export function memoryParents(
  initial: Record<string, string> = {},
): AgentsDeps["parents"] & { rows: Map<string, string> } {
  const rows = new Map(Object.entries(initial));
  const subAgentsOf = (parent: string) =>
    [...rows].filter(([, p]) => p === parent).map(([child]) => child);
  return {
    rows,
    parentOf: async (id) => rows.get(id) ?? null,
    parentsOf: async (ids) =>
      new Map(ids.flatMap((id) => (rows.has(id) ? [[id, rows.get(id)!]] : []))),
    subAgentsOf: async (parent) => subAgentsOf(parent),
    record: async (agentId, parentAgentId, limit) => {
      if (subAgentsOf(parentAgentId).length >= limit) return "tooMany";
      if (rows.has(parentAgentId) || subAgentsOf(agentId).length > 0)
        return "nested";
      rows.set(agentId, parentAgentId);
      return "recorded";
    },
    forget: async (agentId) => {
      for (const [child, parent] of [...rows])
        if (child === agentId || parent === agentId) rows.delete(child);
    },
    namedAgentIds: async () => [...new Set([...rows].flat())],
  };
}

export function unused<T extends object>(fields: Partial<T> = {}): T {
  return new Proxy(fields, {
    get(target, key) {
      if (key in target) return Reflect.get(target, key);
      throw new Error(`Unexpected dependency: ${String(key)}`);
    },
  }) as T;
}

export function stubAgentsService(
  stored: (id: string) => Record<string, unknown> = () => ({}),
  extra: Partial<AgentsDeps> = {},
) {
  const defaultOwner = extra.owner ?? "owner-1";
  const bumpRuntimeState = vi.fn(async () => 1);
  const pushRuntimeState = vi.fn(async () => {});
  const patchSpec = vi.fn(
    async (
      id: string,
      owner: string | undefined,
      patch: Record<string, unknown>,
    ) =>
      parseInfraAgent({
        metadata: {
          name: id,
          labels: { "agent-platform.ai/owner": owner ?? defaultOwner },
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
    isRestricted: async () => false,
    refuseUndecidable: refuseUndecidableForSignedInOwner(),
    owner: defaultOwner,
    actor: defaultOwner,
    repo: unused<AgentsDeps["repo"]>({
      list: async () => [],
      get: async (id) =>
        parseInfraAgent({
          metadata: {
            name: id,
            labels: { "agent-platform.ai/owner": defaultOwner },
          },
          spec: {
            name: "test-agent",
            image: "example.com/agent:latest",
            ...stored(id),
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
      bump: bumpRuntimeState,
      enqueueAfterCommit: pushRuntimeState,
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
    clearDmOptOut: unused(),
    channelsTxRepo: unused(),
    resolveSlackWorkspace: async () => ({ kind: "unknown" }),
    findSlackBindings: async () => [],
    onboardingChecklists: { readMany: async () => new Map() },
    editors: unused<AgentsDeps["editors"]>(),
    actingAsOwner: async () => new Set(),
    grantLock: (_agentId, fn) => fn(),
    parents: memoryParents(),
    subAgentsMax: 10,
    viewer: null,
    resolveUserEmail: async () => null,
    ...extra,
  });
  return { agents, persist, patchSpec, pushRuntimeState, bumpRuntimeState };
}
