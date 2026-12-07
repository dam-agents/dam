import type { AttentionItem, SessionPin } from "api-server-api";
import { useMemo } from "react";

import { useStore } from "../../../store.js";
import type { AgentView } from "../../../types.js";
import { useAttention } from "../../home/api/queries.js";
import { type RowMark, rowMark } from "../lib/row-mark.js";

export interface TreeRow {
  agentId: string;
  sessionId: string;
  item: AttentionItem | null;
  pinned: boolean;
  open: boolean;
  mark: RowMark | null;
}

const NO_ITEMS: readonly AttentionItem[] = Object.freeze([]);

/**
 * UNIT_BOUNDARY_DESCRIPTION: the rows of one Agent's group in the tree: its
 * pinned Sessions in the person's own order, by `position`. A row reads the
 * attention record's current row for the Session, and the pin's own copy when
 * the record has none, so a pin needs no call to a sleeping Agent. A pin with
 * no row anywhere still shows, by its Session id.
 */
export function useGroupRows(
  agent: AgentView,
  pins: readonly SessionPin[],
): { pinned: TreeRow[] } {
  const items = useAttention().data?.items ?? NO_ITEMS;
  const openSessionId = useStore((s) =>
    s.view === "chat" && s.selectedAgent === agent.id ? s.sessionId : null,
  );
  const agentRunning = agent.state === "running";

  const pinned = useMemo(() => {
    const listed = new Map(
      items
        .filter((item) => item.agentId === agent.id)
        .map((item) => [item.sessionId, item] as const),
    );
    return pins
      .filter((pin) => pin.agentId === agent.id)
      .sort((a, b) => a.position - b.position)
      .map((pin): TreeRow => {
        const item = listed.get(pin.sessionId) ?? pin.item;
        const open = pin.sessionId === openSessionId;
        return {
          agentId: pin.agentId,
          sessionId: pin.sessionId,
          item,
          pinned: true,
          open,
          mark: rowMark(item, { agentRunning, open }),
        };
      });
  }, [items, pins, agent.id, agentRunning, openSessionId]);

  return { pinned };
}
