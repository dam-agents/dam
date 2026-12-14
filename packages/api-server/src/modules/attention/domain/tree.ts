import { isUnseenActivity } from "agent-runtime-api";

import type { AttentionRecordRow } from "./types.js";

export const TREE_RECENT_LIMIT = 3;

export interface TreeCounts {
  total: number;
  unread: number;
  failed: number;
  working: number;
}

export interface TreeAgent {
  agentId: string;
  recent: AttentionRecordRow[];
  more: TreeCounts;
}

const keyOf = (row: Pick<AttentionRecordRow, "agentId" | "sessionId">) =>
  `${row.agentId}:${row.sessionId}`;

const isUnseen = (row: AttentionRecordRow): boolean =>
  isUnseenActivity(row.activityAt?.toISOString(), row.seenAt?.toISOString());

function countsOf(rows: readonly AttentionRecordRow[]): TreeCounts {
  const prompted = rows.filter((row) => row.promptedAt !== null);
  return {
    total: rows.length,
    unread: prompted.filter(isUnseen).length,
    failed: prompted.filter((row) => row.failed && isUnseen(row)).length,
    working: rows.filter((row) => row.working).length,
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: one owner's left nav tree, read from the
 * attention record so it never wakes a sleeping Agent. Each owned Agent gets
 * one entry, also an Agent with no rows. Pinned Sessions are left out, since
 * the tree shows them from the pins. The recent rows are the Sessions the
 * owner sent a prompt in, newest prompt first, at most three. Every other row
 * goes behind "N more" and is counted: unread and failed count only a Session
 * the owner wrote in, so a scheduled run nobody replied to adds to the total
 * alone, and a failed Session stops counting once the owner has seen it since
 * its last activity. Working counts every Session, whatever its type.
 */
export function attentionTree(
  agentIds: readonly string[],
  rows: readonly AttentionRecordRow[],
  pinnedKeys: ReadonlySet<string>,
): TreeAgent[] {
  return agentIds.map((agentId) => {
    const unpinned = rows.filter(
      (row) => row.agentId === agentId && !pinnedKeys.has(keyOf(row)),
    );
    const recent = unpinned
      .filter((row) => row.promptedAt !== null)
      .sort(
        (a, b) =>
          (b.promptedAt?.getTime() ?? 0) - (a.promptedAt?.getTime() ?? 0),
      )
      .slice(0, TREE_RECENT_LIMIT);
    const shown = new Set(recent);
    return {
      agentId,
      recent,
      more: countsOf(unpinned.filter((row) => !shown.has(row))),
    };
  });
}
