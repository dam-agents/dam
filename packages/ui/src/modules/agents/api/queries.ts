import { skipToken, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";

import { api } from "../../../api.js";
import { queryClient } from "../../../query-client.js";
import { type PlatformStore, useStore } from "../../../store.js";
import { trpc } from "../../../trpc.js";
import type { AgentState, AgentView } from "../../../types.js";
import {
  type AgentReadiness,
  agentReadiness,
  untilAgentReady,
} from "../lib/agent-start.js";
import { departedAgents } from "../lib/deleted-agent.js";
import {
  keepSlackChannelNames,
  slackNameRetryMs,
  slackNamesMissingSince,
} from "../lib/slack-channel-names.js";

export const agentsKeys = {
  root: ["agents"] as const,
  listWithChannels: () => [...agentsKeys.root, "list-with-channels"] as const,
};

interface AgentsData {
  list: readonly AgentView[];
  shared: readonly AgentView[];
  slackNamesMissingSince?: number | undefined;
}

export function useAgents() {
  return useQuery({
    queryKey: agentsKeys.listWithChannels(),
    queryFn: async () => {
      const [fetched, availableChannels] = await Promise.all([
        api.agents.list.query({ scope: "all" }),
        api.channels.available.query(),
      ]);
      const previous = queryClient.getQueryData<AgentsData>(
        agentsKeys.listWithChannels(),
      );
      const before = previous && [...previous.list, ...previous.shared];
      const listed = keepSlackChannelNames(before, fetched);
      const list = listed.filter((a) => a.access.role === "owner");
      const shared = listed.filter((a) => a.access.role === "editor");
      for (const { id, notice } of departedAgents(before, listed)) {
        useStore.getState().markAgentDeparted(id, notice);
        void queryClient.invalidateQueries({
          queryKey: trpc.agents.get.queryKey({ id }),
        });
      }
      return {
        list,
        shared,
        availableChannels,
        slackNamesMissingSince: slackNamesMissingSince(
          previous?.slackNamesMissingSince,
          listed,
          Date.now(),
        ),
      };
    },
    staleTime: 5000,
    refetchInterval: (query) =>
      slackNameRetryMs(query.state.data?.slackNamesMissingSince, Date.now()),
    meta: { errorToast: "Can't reach the server — agent list may be stale" },
  });
}

const EMPTY_AGENTS: readonly AgentView[] = Object.freeze([]);

export function useAgentsList(): readonly AgentView[] {
  const { data } = useAgents();
  return data?.list ?? EMPTY_AGENTS;
}

export function useSharedAgents(): readonly AgentView[] {
  const { data } = useAgents();
  return data?.shared ?? EMPTY_AGENTS;
}

export function findAgent(
  data: AgentsData | undefined,
  agentId: string,
): AgentView | null {
  return (
    data?.list.find((a) => a.id === agentId) ??
    data?.shared.find((a) => a.id === agentId) ??
    null
  );
}

export function useAgent(agentId: string | null): AgentView | null {
  const { data } = useAgents();
  return agentId ? findAgent(data, agentId) : null;
}

export function cachedAgent(agentId: string): AgentView | null {
  return findAgent(
    queryClient.getQueryData<AgentsData>(agentsKeys.listWithChannels()),
    agentId,
  );
}

export function useAgentRunState(
  agentId: string | null,
): AgentState | undefined {
  return useAgent(agentId)?.state;
}

export function useAgentDisplayName(agentId: string): string;
export function useAgentDisplayName(agentId: string | null): string | null;
export function useAgentDisplayName(agentId: string | null): string | null {
  const agent = useAgent(agentId);
  if (!agentId) return null;
  return agent?.name ?? agentId;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The name of the Agent a page opens on, null until
 * it is known, so the page never shows the Agent's id in its place. The Agent's
 * own read answers before the list on a cold load, so either one names it.
 */
export function useAgentName(agentId: string | null): string | null {
  const listed = useAgent(agentId);
  const { data: read } = useQuery({
    ...trpc.agents.get.queryOptions(agentId ? { id: agentId } : skipToken),
    retry: false,
  });
  return listed?.name ?? read?.name ?? null;
}

export type AgentReach = "operable" | "unreachable" | "inoperable";

function reachIn(
  s: PlatformStore,
  agentId: string | null,
  runState: AgentState | undefined,
): AgentReach {
  if (
    agentId === null ||
    runState !== "running" ||
    s.restartingAgents.has(agentId)
  )
    return "inoperable";
  return s.unreachableAgents.has(agentId) ? "unreachable" : "operable";
}

export function useAgentReach(agentId: string | null): AgentReach {
  const runState = useAgentRunState(agentId);
  return useStore((s) => reachIn(s, agentId, runState));
}

export function useIsAgentOperable(agentId: string | null): boolean {
  return useAgentReach(agentId) === "operable";
}

export function useOperableAgentIds(
  agents: readonly AgentView[],
): ReadonlySet<string> {
  const ids = useStore(
    useShallow((s) =>
      agents
        .filter((a) => reachIn(s, a.id, a.state) === "operable")
        .map((a) => a.id),
    ),
  );
  return useMemo(() => new Set(ids), [ids]);
}

export function useIsAgentAnswerableSoon(agentId: string | null): boolean {
  const operable = useIsAgentOperable(agentId);
  const runState = useAgentRunState(agentId);
  const unreachable = useStore((s) =>
    agentId ? s.unreachableAgents.has(agentId) : false,
  );
  return (
    operable ||
    (!unreachable &&
      (runState === "starting" || runState === "preparing_workspace"))
  );
}

export function agentReadinessNow(
  agentId: string,
  evenUnreachable = false,
): AgentReadiness {
  const agent = cachedAgent(agentId) ?? undefined;
  const store = useStore.getState();
  const reach = reachIn(store, agentId, agent?.state);
  return agentReadiness(
    agent,
    reach === "operable" || (evenUnreachable && reach === "unreachable"),
    store.restartingAgents.has(agentId),
  );
}

export function untilAgentOperable(
  agentId: string,
  { evenUnreachable = false } = {},
): Promise<void> | null {
  return untilAgentReady(
    () => agentReadinessNow(agentId, evenUnreachable),
    (onChange) => {
      const offQueries = queryClient.getQueryCache().subscribe(onChange);
      const offStore = useStore.subscribe(onChange);
      return () => {
        offQueries();
        offStore();
      };
    },
  );
}

function isDeniedAgentRead(error: unknown): boolean {
  const code = (error as { data?: { code?: unknown } } | null)?.data?.code;
  return code === "NOT_FOUND" || code === "FORBIDDEN";
}

export function useIsAgentInaccessible(agentId: string | null): boolean {
  const { error } = useQuery({
    ...trpc.agents.get.queryOptions(agentId ? { id: agentId } : skipToken),
    retry: false,
  });
  return isDeniedAgentRead(error);
}

/* UNIT_BOUNDARY_DESCRIPTION: the Agent Editors the platform took off one of the viewer's Agents because it acted as them on the platform; only its owner reads them. */
export function useRemovedAgentEditors(agentId: string) {
  return useQuery({
    ...trpc.agents.removedEditors.queryOptions({ id: agentId }),
    retry: false,
  });
}

export function useAgentConnections(agentId: string | null) {
  return useQuery({
    ...trpc.connections.getAgentConnections.queryOptions(
      agentId ? { agentId: agentId } : skipToken,
    ),
    retry: false,
    refetchOnMount: "always",
  });
}
