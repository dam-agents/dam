import { useQuery } from "@tanstack/react-query";
import type { ConnectionView } from "api-server-api";
import { useEffect, useMemo, useRef } from "react";

import { queryClient } from "../../../query-client.js";
import { trpc } from "../../../trpc.js";
import { useAgent, useAgentConnections } from "../../agents/api/queries.js";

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
 * all an Agent Editor sees of the owner's library, and never their own.
 */
export function useAgentPageConnections(agentId: string | null): {
  data: ConnectionView[] | undefined;
  isSuccess: boolean;
  isPending: boolean;
  isError: boolean;
} {
  const shared = useAgent(agentId)?.access.role === "editor";
  const own = useAppConnections({ enabled: !shared });
  const granted = useAgentConnections(shared ? agentId : null);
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

/* UNIT_BOUNDARY_DESCRIPTION: the arguments one tool of an MCP connection takes, read from its server each time the owner opens a rule, and kept no longer. A server that cannot be read leaves the owner to type the names, so it is no error of the page. */
export function useToolArguments(connectionId: string, tool: string) {
  return useQuery({
    ...trpc.connections.listToolArguments.queryOptions({
      id: connectionId,
      tool,
    }),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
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

/**
 * UNIT_BOUNDARY_DESCRIPTION: what the catalog offers a Restricted Agent: the
 * Templates whose Connections it may hold, and the ids of the owner's
 * Connections it may hold; nothing until it is read. Null for any other
 * agent, which is offered everything and never asks.
 */
export interface RestrictedOffer {
  templates: ReadonlySet<string>;
  allowed: ReadonlySet<string>;
}

/* UNIT_BOUNDARY_DESCRIPTION: a Restricted Agent's offer before it is read, or when it could not be: nothing, so the catalog never shows what the agent could not take. */
const NOTHING_OFFERED: RestrictedOffer = {
  templates: new Set(),
  allowed: new Set(),
};

export function useRestrictedOffer(
  agentId: string | null,
): RestrictedOffer | null {
  const restricted = useAgent(agentId)?.restricted === true;
  const enabled = restricted && agentId !== null;
  const { data } = useQuery({
    ...trpc.connections.restrictedOffer.queryOptions({
      agentId: agentId ?? "",
    }),
    enabled,
  });
  /* UNIT_BOUNDARY_DESCRIPTION: the offer is read again whenever the owner's list of Connections is, whichever path made, changed or removed one, so a new Connection is judged before it is shown and never shown on a verdict from before it existed. */
  const listedAt = useAppConnections({ enabled }).dataUpdatedAt;
  const seenAt = useRef(listedAt);
  useEffect(() => {
    const before = seenAt.current;
    seenAt.current = listedAt;
    if (!enabled || before === 0 || before === listedAt) return;
    void queryClient.invalidateQueries({
      queryKey: trpc.connections.restrictedOffer.pathKey(),
    });
  }, [enabled, listedAt]);
  return useMemo(() => {
    if (!restricted) return null;
    if (!data) return NOTHING_OFFERED;
    return {
      templates: new Set(data.templates),
      allowed: new Set(data.allowed),
    };
  }, [restricted, data]);
}
