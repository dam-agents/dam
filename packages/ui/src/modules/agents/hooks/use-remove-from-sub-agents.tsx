import { type ReactNode, useCallback, useState } from "react";

import { CheckboxItem } from "@/components/ui/checkbox";

import { queryClient } from "../../../query-client.js";
import { useStore } from "../../../store.js";
import { trpc } from "../../../trpc.js";
import type { AgentView } from "../../../types.js";
import { useChangeAgentConnections } from "../api/mutations.js";
import { AgentNames } from "../components/agent-names.js";
import { holds } from "../lib/agent-permissions.js";
import { useSubAgents } from "./use-sub-agents.js";

export interface RemovalRequest {
  connectionId: string;
  section: "connections" | "providers";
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
 * sub-agents hold it too, as a copy taken when they were made or as a grant
 * of their own. Only at that moment, and only for that
 * Connection, it reads the sub-agents the caller may change Connections on.
 * When some hold it, the confirmation names them with "Remove it from them
 * too" ticked; a sub-agent it could not read is named apart, so a failed read
 * never looks like one that does not hold it. With nothing to name and no
 * question of its own, the removal goes on without a dialog, as before.
 * Resolves true when the removal from this Agent goes ahead; the caller makes
 * that removal.
 */
export function useRemoveFromSubAgents(
  agentId: string,
): (request: RemovalRequest) => Promise<boolean> {
  const subAgents = useSubAgents(agentId);
  const showConfirm = useStore((s) => s.showConfirm);
  const change = useChangeAgentConnections();

  return useCallback(
    async ({ connectionId, section, title, confirmLabel, body, alwaysAsk }) => {
      const { holding, unread } = await holdersOf(
        subAgents.filter((s) => holds(s.access, "connections:manage")),
        connectionId,
      );
      if (!alwaysAsk && holding.length === 0 && unread.length === 0)
        return true;
      const choice = { alsoFromSubAgents: true };
      const ok = await showConfirm(
        <RemovalBody
          body={body}
          section={section}
          holding={holding}
          unread={unread}
          onAlsoChange={(value) => {
            choice.alsoFromSubAgents = value;
          }}
        />,
        title,
        { kind: "destructive", confirmLabel },
      );
      if (ok && choice.alsoFromSubAgents)
        for (const sub of holding)
          change.mutate({ agentId: sub.id, grant: [], revoke: [connectionId] });
      return ok;
    },
    [subAgents, showConfirm, change],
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

const PAGE: Record<RemovalRequest["section"], string> = {
  connections: "Connections",
  providers: "Providers",
};

function RemovalBody({
  body,
  section,
  holding,
  unread,
  onAlsoChange,
}: {
  body?: ReactNode;
  section: RemovalRequest["section"];
  holding: readonly AgentView[];
  unread: readonly AgentView[];
  onAlsoChange: (value: boolean) => void;
}) {
  const [also, setAlso] = useState(true);
  const one = holding.length === 1;
  return (
    <div className="flex flex-col gap-4">
      {body}
      {holding.length > 0 && (
        <p data-testid="remove-from-sub-agents-holding">
          {one ? "Its sub-agent " : "Its sub-agents "}
          <AgentNames agents={holding} /> {one ? "holds" : "hold"} it too.
          Removing it from this agent leaves it on{" "}
          {one ? "that sub-agent" : "those sub-agents"}.
        </p>
      )}
      {holding.length > 0 && (
        <CheckboxItem
          label={
            one
              ? "Remove it from this sub-agent too"
              : "Remove it from these sub-agents too"
          }
          checked={also}
          onCheckedChange={(value) => {
            const next = value === true;
            setAlso(next);
            onAlsoChange(next);
          }}
          testId="remove-from-sub-agents"
        />
      )}
      {unread.length > 0 && (
        <p data-testid="remove-from-sub-agents-unread">
          Could not check <AgentNames agents={unread} />: look at{" "}
          {unread.length === 1 ? "its" : "their"} {PAGE[section]} page.
        </p>
      )}
    </div>
  );
}
