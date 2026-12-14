import type { AttentionItem } from "api-server-api";
import { match } from "ts-pattern";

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
  return match(mark)
    .with("failed", () => `Failed ${ago}`)
    .with("working", () => `Working, last activity ${ago}`)
    .with("unread", () => `Unread, finished ${ago}`)
    .with(null, () => `Last activity ${ago}`)
    .exhaustive();
}
