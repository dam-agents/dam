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
 * for the places that stand in for its rows: the folded group's line, its
 * avatar badge and the panel's total. Every pinned and recent row counts by
 * its own mark, and the "N more" line adds its unread and failed. A failed
 * row stops counting once the person has seen it since it failed, as the
 * server counts the rows behind "N more".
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

export type GroupBadge = { kind: "count"; count: number } | { kind: "working" };

export function groupBadge(alerts: GroupAlerts): GroupBadge | null {
  const count = alerts.unread + alerts.failed;
  if (count > 0) return { kind: "count", count };
  if (alerts.working > 0) return { kind: "working" };
  return null;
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

export function treeTotal(groups: readonly GroupAlerts[]): string | null {
  const pinned = groups.reduce((sum, g) => sum + g.pinned, 0);
  const unread = groups.reduce((sum, g) => sum + g.unread, 0);
  if (pinned === 0 && unread === 0) return null;
  return [`${pinned} pinned`, unread > 0 && `${unread} unread`]
    .filter(Boolean)
    .join(" · ");
}
