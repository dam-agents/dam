// TEST_OVERVIEW: The summaries under the section names of an Agent's settings ask the server only what the viewer may read. Each read needs one scope on the Agent, and the server refuses it to a viewer who does not hold that scope, so the read is not made at all. The owner is asked for every read. An editor with the list every editor holds is asked for the schedules alone, and a longer list adds exactly the reads its scopes allow. The connections a Shared Agent's settings show are the owner's, read on the owner's behalf, and follow the same rule.
import { type AgentAccess, EDITOR_SCOPES, type Scope } from "api-server-api";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentView } from "../../types.js";

type AgentRead = (agentId?: string | null) => unknown;

const reads = vi.hoisted(() => {
  const read = (result: unknown) => vi.fn<AgentRead>(() => result);
  return {
    connections: read({ data: undefined }),
    schedules: read({ data: [] }),
    skills: read({ data: undefined }),
    skillSources: read(null),
    harnessStatus: read({ data: undefined }),
    harnessConfig: read({ hasRun: false, pending: true }),
    egressPreset: read({ data: undefined }),
    telegramChats: read({ data: undefined }),
    providers: read({ granted: [], owned: [], loaded: false, failed: false }),
    spend: read({ data: undefined, isError: false }),
    chatForms: read({ data: undefined }),
  };
});

const known = vi.hoisted(() => ({ agent: null as AgentView | null }));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: undefined, isSuccess: false }),
}));
vi.mock("../../trpc.js", () => ({
  trpc: {
    connections: {
      list: { queryOptions: () => ({}) },
      listTemplates: { queryOptions: () => ({}) },
    },
  },
}));
vi.mock("../../query-client.js", () => ({ queryClient: {} }));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgent: () => known.agent,
  useAgents: () => ({
    data: { availableChannels: { slack: true, telegram: true } },
  }),
  useAgentConnections: reads.connections,
}));
vi.mock("../../modules/agents/api/harness-config.js", () => ({
  useHarnessConfigStatus: reads.harnessStatus,
  useResolvedHarnessConfig: reads.harnessConfig,
}));
vi.mock("../../modules/agents/api/skills.js", () => ({
  useSkillsState: reads.skills,
  useSkillSourceCount: reads.skillSources,
}));
vi.mock("../../modules/agents/hooks/use-root-driver.js", () => ({
  useRootDriver: () => null,
}));
vi.mock("../../modules/a2ui/api/queries.js", () => ({
  useChatFormPreferences: reads.chatForms,
}));
vi.mock("../../modules/egress-rules/api/queries.js", () => ({
  useCurrentPreset: reads.egressPreset,
}));
vi.mock("../../modules/home/hooks/use-default-model-notices.js", () => ({
  useDefaultModelNotices: () => ({ byAgentEvenDismissed: new Map() }),
}));
vi.mock("../../modules/satellites/api/queries.js", () => ({
  NO_SATELLITES: [],
  useSatellites: () => ({ data: [] }),
}));
vi.mock("../../modules/schedules/api/queries.js", () => ({
  useSchedules: reads.schedules,
}));
vi.mock("../../modules/sessions/api/session-pair.js", () => ({
  useProviderConnections: reads.providers,
}));
vi.mock("../../modules/spend/api/queries.js", () => ({
  useAgentSpendStatus: reads.spend,
}));
vi.mock("../../modules/telegram/api/queries.js", () => ({
  useTelegramChats: reads.telegramChats,
}));

const { useSectionSummaries } =
  await import("../../modules/sandboxes/hooks/use-section-summaries.js");

const agentWith = (access: AgentAccess) =>
  ({
    id: "agent-a",
    name: "Alpha",
    env: [],
    channels: [],
    access,
  }) as unknown as AgentView;

const editorHolding = (scopes: readonly Scope[]) =>
  agentWith({
    role: "editor",
    ownerEmail: "alice@example.com",
    editors: ["bob@example.com"],
    scopes: [...scopes],
  });

function readsAskedFor(agent: AgentView): string[] {
  known.agent = agent;
  renderToStaticMarkup(
    createElement(() => {
      useSectionSummaries(agent);
      return null;
    }),
  );
  return Object.entries(reads)
    .filter(([, read]) => read.mock.calls.some(([id]) => id === agent.id))
    .map(([name]) => name)
    .sort();
}

beforeEach(() => {
  for (const read of Object.values(reads)) read.mockClear();
});

describe("the reads behind the section summaries", () => {
  // TEST_SCENARIO: the owner holds every scope, so every summary's read is asked of their Agent.
  it("asks every read for the owner", () => {
    expect(readsAskedFor(agentWith({ role: "owner", editors: [] }))).toEqual(
      Object.keys(reads).sort(),
    );
  });

  // TEST_SCENARIO: an editor holds `agent:read` and `schedules:manage`. Only the schedules read is asked of the Shared Agent; the owner's connections on it, its spend, skills, model settings, network preset, Telegram chats and chat forms are never asked for.
  it("asks an editor with the list every editor holds for the schedules alone", () => {
    expect(readsAskedFor(editorHolding(EDITOR_SCOPES))).toEqual(["schedules"]);
  });

  // TEST_SCENARIO: a longer list adds the reads its scopes allow and no other: `egressRules:read` adds the network preset, and `connections:read` adds the Agent's connections and providers.
  it("asks the reads a longer list allows", () => {
    expect(
      readsAskedFor(editorHolding([...EDITOR_SCOPES, "egressRules:read"])),
    ).toEqual(["egressPreset", "schedules"]);
    for (const read of Object.values(reads)) read.mockClear();
    expect(
      readsAskedFor(editorHolding([...EDITOR_SCOPES, "connections:read"])),
    ).toEqual(["connections", "providers", "schedules"]);
  });
});
