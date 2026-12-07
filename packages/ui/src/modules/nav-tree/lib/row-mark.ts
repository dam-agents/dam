import type { AttentionItem } from "api-server-api";

import { timeAgo } from "@/lib/format-time";

import { isUnreadAttention } from "../../home/lib/unread.js";

export type RowMark = "failed" | "working" | "unread";

export const ROW_MARK_LABELS: Record<RowMark, string> = {
  failed: "Failed",
  working: "Working",
  unread: "Unread",
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: the one mark a tree row shows, from its attention
 * row, in the order failed, working, unread. Working counts only while the
 * Agent runs, as the activity list decides it, and the open Session is never
 * unread. A row with none of the three is read and shows no mark.
 */
export function rowMark(
  item: AttentionItem | null,
  { agentRunning, open }: { agentRunning: boolean; open: boolean },
): RowMark | null {
  if (!item) return null;
  if (item.failed) return "failed";
  if (item.working && agentRunning) return "working";
  if (!open && isUnreadAttention(item)) return "unread";
  return null;
}

export function rowStateLabel(
  mark: RowMark | null,
  item: AttentionItem | null,
  now: Date = new Date(),
): string | null {
  if (!item) return null;
  const ago = timeAgo(item.activityAt ?? item.createdAt, now);
  switch (mark) {
    case "failed":
      return `Failed ${ago}`;
    case "working":
      return `Working, last activity ${ago}`;
    case "unread":
      return `Unread, finished ${ago}`;
    case null:
      return `Last activity ${ago}`;
  }
}
