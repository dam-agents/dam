import { type ReactNode, useCallback } from "react";

import { queryClient } from "../../../query-client.js";
import { useStore } from "../../../store.js";
import { trpc } from "../../../trpc.js";
import type { AgentView } from "../../../types.js";
import { AgentNames } from "../components/agent-names.js";
import { holds } from "../lib/agent-permissions.js";
import { useSubAgents } from "./use-sub-agents.js";

export interface RemovalRequest {
  connectionId: string;
  title: string;
  confirmLabel: string;
  body?: ReactNode;
  alwaysAsk?: boolean;
}

interface Holders {
  holding: AgentView[];
  unread: AgentView[];
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The removal of a Connection from an Agent whose
 * sub-agents hold it too. They hold it as this Agent holds it, so the server
 * takes it from them in the same step and nothing here removes it from them.
 * Only at that moment, and only for that Connection, it reads the sub-agents
 * whose Connections the caller may read. When some hold it, the confirmation
 * names them and says they lose it too; a sub-agent it could not read is
 * named apart, so a failed read never looks like one that does not hold it.
 * With nothing to name and no question of its own, the removal goes on
 * without a dialog, as before. Resolves true when the removal from this Agent
 * goes ahead; the caller makes that removal.
 */
export function useRemoveFromSubAgents(
  agentId: string,
): (request: RemovalRequest) => Promise<boolean> {
  const subAgents = useSubAgents(agentId);
  const showConfirm = useStore((s) => s.showConfirm);

  return useCallback(
    async ({ connectionId, title, confirmLabel, body, alwaysAsk }) => {
      const { holding, unread } = await holdersOf(
        subAgents.filter((s) => holds(s.access, "connections:read")),
        connectionId,
      );
      if (!alwaysAsk && holding.length === 0 && unread.length === 0)
        return true;
      return showConfirm(
        <RemovalBody body={body} holding={holding} unread={unread} />,
        title,
        { kind: "destructive", confirmLabel },
      );
    },
    [subAgents, showConfirm],
  );
}

async function holdersOf(
  subAgents: readonly AgentView[],
  connectionId: string,
): Promise<Holders> {
  const read = await Promise.allSettled(
    subAgents.map((sub) =>
      queryClient.fetchQuery(
        trpc.connections.getAgentConnections.queryOptions({ agentId: sub.id }),
      ),
    ),
  );
  const holders: Holders = { holding: [], unread: [] };
  read.forEach((result, i) => {
    const sub = subAgents[i]!;
    if (result.status === "rejected") holders.unread.push(sub);
    else if (
      result.value.connections.some((c) => c.connectionId === connectionId)
    )
      holders.holding.push(sub);
  });
  return holders;
}

function RemovalBody({
  body,
  holding,
  unread,
}: {
  body?: ReactNode;
  holding: readonly AgentView[];
  unread: readonly AgentView[];
}) {
  return (
    <div className="flex flex-col gap-4">
      {body}
      {holding.length > 0 && (
        <p data-testid="remove-from-sub-agents-holding">
          {holding.length === 1 ? "Its sub-agent " : "Its sub-agents "}
          <AgentNames agents={holding} />{" "}
          {holding.length === 1 ? "loses" : "lose"} it too.
        </p>
      )}
      {unread.length > 0 && (
        <p data-testid="remove-from-sub-agents-unread">
          Could not check <AgentNames agents={unread} />. If{" "}
          {unread.length === 1
            ? "it holds it, it loses"
            : "they hold it, they lose"}{" "}
          it too.
        </p>
      )}
    </div>
  );
}
