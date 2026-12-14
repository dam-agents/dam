import type { AttentionItem, SessionPin } from "api-server-api";
import { useMemo } from "react";

import type { AgentView } from "../../../types.js";
import { useAttention } from "../../home/api/queries.js";
import { useAttentionTree } from "../api/queries.js";
import { type GroupRows, groupRows } from "../lib/group-rows.js";
import { useOpenSessionRow } from "./use-open-session-row.js";

const NO_ITEMS: readonly AttentionItem[] = Object.freeze([]);

/**
 * UNIT_BOUNDARY_DESCRIPTION: the rows of every Agent's group in the tree, by
 * Agent id. Pinned rows come from the pins and the attention record, recent
 * rows and the "N more" counts from `attention.treeForOwner`, so these rows
 * ask no Agent and a sleeping Agent stays asleep. The open Session's extra
 * row reads the Agent's own list only while the Agent is awake.
 */
export function useGroupRows(
  agents: readonly AgentView[],
  pins: readonly SessionPin[],
): ReadonlyMap<string, GroupRows> {
  const items = useAttention().data?.items ?? NO_ITEMS;
  const tree = useAttentionTree().data;
  const open = useOpenSessionRow(tree, pins);

  return useMemo(() => {
    const listed = new Map<string, Map<string, AttentionItem>>();
    for (const item of items) {
      const own = listed.get(item.agentId) ?? new Map<string, AttentionItem>();
      own.set(item.sessionId, item);
      listed.set(item.agentId, own);
    }
    const treeByAgent = new Map(tree?.map((entry) => [entry.agentId, entry]));
    return new Map(
      agents.map((agent) => [
        agent.id,
        groupRows({
          agentId: agent.id,
          agentRunning: agent.state === "running",
          pins,
          listed: listed.get(agent.id) ?? new Map(),
          tree: treeByAgent.get(agent.id),
          openSessionId: open.agentId === agent.id ? open.sessionId : null,
          openRow: open.row,
        }),
      ]),
    );
  }, [agents, pins, items, tree, open.agentId, open.sessionId, open.row]);
}
