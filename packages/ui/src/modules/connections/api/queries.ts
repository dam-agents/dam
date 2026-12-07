import { useQuery } from "@tanstack/react-query";
import type { ConnectionView } from "api-server-api";

import { queryClient } from "../../../query-client.js";
import { trpc } from "../../../trpc.js";
import { useAgent, useAgentConnections } from "../../agents/api/queries.js";
import { holds } from "../../agents/lib/agent-permissions.js";

export function useAppConnections(options?: {
  enabled?: boolean;
  fresh?: boolean;
}) {
  return useQuery({
    ...trpc.connections.list.queryOptions(),
    enabled: options?.enabled ?? true,
    ...(options?.fresh
      ? { staleTime: 0, refetchOnMount: "always" as const }
      : {}),
    meta: { errorToast: "Couldn't load connections" },
  });
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The connections an Agent's settings show. On the
 * viewer's own agent that is their whole library. On a Shared Agent it is the
 * owner's connections granted to that agent, read on the owner's behalf:
 * all an Agent Editor sees of the owner's library, and never their own. An
 * editor who does not hold `connections:read` there is not asked for them and
 * sees none.
 */
export function useAgentPageConnections(agentId: string | null): {
  data: ConnectionView[] | undefined;
  isSuccess: boolean;
  isPending: boolean;
  isError: boolean;
} {
  const access = useAgent(agentId)?.access;
  const shared = access?.role === "editor";
  const own = useAppConnections({ enabled: !shared });
  const granted = useAgentConnections(
    shared && holds(access, "connections:read") ? agentId : null,
  );
  if (!shared) return own;
  return {
    data: granted.data?.connections.flatMap((c) =>
      c.connection ? [c.connection] : [],
    ),
    isSuccess: granted.isSuccess,
    isPending: granted.isPending,
    isError: granted.isError,
  };
}

export function useGitHubAppInstallations(
  connectionId: string,
  enabled: boolean,
) {
  return useQuery({
    ...trpc.connections.githubAppInstallations.queryOptions({ connectionId }),
    enabled,
    retry: 1,
  });
}

export function useConnectionTemplates(options?: { enabled?: boolean }) {
  return useQuery({
    ...trpc.connections.listTemplates.queryOptions(),
    enabled: options?.enabled ?? true,
    meta: { errorToast: "Couldn't load connection templates" },
  });
}

export function fetchConnection(id: string) {
  return queryClient.query({
    ...trpc.connections.get.queryOptions({ id }),
    staleTime: 0,
  });
}
