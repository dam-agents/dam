import { isUnreadAttention } from "../../home/lib/unread.js";
import type { GroupRows, TreeRow } from "./group-rows.js";

export interface GroupAlerts {
  pinned: number;
  unread: number;
  failed: number;
  working: number;
}

const countsAsFailed = (row: TreeRow) =>
  row.mark === "failed" && !!row.item && isUnreadAttention(row.item);

/**
 * UNIT_BOUNDARY_DESCRIPTION: what one Agent's group holds for the person,
 * for the places that stand in for its rows: the folded group's line, the
 * collapsed sidebar's dot and the unread pills, which count the rows by the
 * same rule. Every pinned and recent row counts by its own mark,
 * and the "N more" line adds its unread and failed. A failed row stops
 * counting once the person has seen it since it failed, as the server counts
 * the rows behind "N more".
 */
export function groupAlerts({ pinned, recent, more }: GroupRows): GroupAlerts {
  const rows = [...pinned, ...recent];
  return {
    pinned: pinned.length,
    unread:
      rows.filter((row) => row.mark === "unread").length + (more?.unread ?? 0),
    failed: rows.filter(countsAsFailed).length + (more?.failed ?? 0),
    working: rows.filter((row) => row.mark === "working").length,
  };
}

export const rowCountsAsAlert = (row: TreeRow) =>
  row.mark === "unread" || countsAsFailed(row);

export function hasUnreadOrFailed(alerts: GroupAlerts): boolean {
  return alerts.unread + alerts.failed > 0;
}

export function groupSummary(alerts: GroupAlerts): string {
  return [
    `${alerts.pinned} pinned`,
    alerts.unread > 0 && `${alerts.unread} unread`,
    alerts.failed > 0 && `${alerts.failed} failed`,
    alerts.working > 0 && `${alerts.working} working`,
  ]
    .filter(Boolean)
    .join(" · ");
}
