import type {
  AttentionItem,
  AttentionTreeAgent,
  AttentionTreeCounts,
  SessionPin,
} from "api-server-api";

import { isUnreadAttention } from "../../home/lib/unread.js";
import { type RowMark, rowMark } from "./row-mark.js";

export interface TreeRow {
  agentId: string;
  sessionId: string;
  item: AttentionItem | null;
  pinned: boolean;
  open: boolean;
  mark: RowMark | null;
}

export interface OpenSessionRow {
  agentId: string;
  sessionId: string;
  item: AttentionItem | null;
  recorded: AttentionItem | null;
}

export interface GroupRows {
  pinned: TreeRow[];
  recent: TreeRow[];
  more: AttentionTreeCounts | null;
}

interface GroupInput {
  agentId: string;
  agentRunning: boolean;
  pins: readonly SessionPin[];
  listed: ReadonlyMap<string, AttentionItem>;
  tree: AttentionTreeAgent | undefined;
  openSessionId: string | null;
  openRow: OpenSessionRow | null;
}

function withoutOpenRow(
  more: AttentionTreeCounts,
  recorded: AttentionItem,
): AttentionTreeCounts {
  const prompted = recorded.promptedAt !== null;
  const unseen = isUnreadAttention(recorded);
  return {
    total: Math.max(0, more.total - 1),
    unread: Math.max(0, more.unread - (prompted && unseen ? 1 : 0)),
    failed: Math.max(
      0,
      more.failed - (prompted && recorded.failed && unseen ? 1 : 0),
    ),
    working: Math.max(0, more.working - (recorded.working ? 1 : 0)),
  };
}

function withWorkingGate(
  more: AttentionTreeCounts,
  agentRunning: boolean,
): AttentionTreeCounts {
  return agentRunning ? more : { ...more, working: 0 };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the rows of one Agent's group in the tree. The
 * pinned Sessions come first, in the person's own order by `position`, each
 * from the attention record's current row or the pin's own copy. Then the
 * recent rows, in the order the server gives them, which is the owner's last
 * prompt, and never a pinned Session. The open Session joins at the end when
 * it is neither, and leaves the counts of the "N more" line, which counted it.
 * The line counts working only while the Agent runs, as a row's mark does.
 */
export function groupRows({
  agentId,
  agentRunning,
  pins,
  listed,
  tree,
  openSessionId,
  openRow,
}: GroupInput): GroupRows {
  const row = (
    sessionId: string,
    item: AttentionItem | null,
    pinned: boolean,
  ): TreeRow => {
    const open = sessionId === openSessionId;
    return {
      agentId,
      sessionId,
      item,
      pinned,
      open,
      mark: rowMark(item, { agentRunning, open }),
    };
  };

  const ownPins = pins
    .filter((pin) => pin.agentId === agentId)
    .sort((a, b) => a.position - b.position);
  const pinnedIds = new Set(ownPins.map((pin) => pin.sessionId));
  const pinned = ownPins.map((pin) =>
    row(pin.sessionId, listed.get(pin.sessionId) ?? pin.item, true),
  );
  const recent = (tree?.recent ?? [])
    .filter((item) => !pinnedIds.has(item.sessionId))
    .map((item) => row(item.sessionId, item, false));

  let more = tree ? withWorkingGate(tree.more, agentRunning) : null;
  const showOpen =
    openRow !== null &&
    openRow.agentId === agentId &&
    !pinnedIds.has(openRow.sessionId) &&
    !recent.some((r) => r.sessionId === openRow.sessionId);
  if (showOpen) {
    recent.push(row(openRow.sessionId, openRow.item, false));
    if (more && openRow.recorded) more = withoutOpenRow(more, openRow.recorded);
  }
  return { pinned, recent, more };
}
