import type { CSSProperties } from "react";

export type SidebarPanelId = "files" | "artifacts" | "processes";

export type PanelWeights = Record<SidebarPanelId, number>;

export type SidebarPanel = { id: SidebarPanelId; open: boolean };

export type DividerPair = { above: SidebarPanelId; below: SidebarPanelId };

export type PanelMeasure = { weight: number; px: number };

const MIN_PANEL_PX = 120;
const COLLAPSED_PANEL_PX = 44;
export const DEFAULT_PANEL_WEIGHT = 1;

export function dividerPairs(panels: readonly SidebarPanel[]): DividerPair[] {
  const pairs: DividerPair[] = [];
  let above: SidebarPanelId | null = null;
  for (const panel of panels) {
    if (!panel.open) continue;
    if (above !== null) pairs.push({ above, below: panel.id });
    above = panel.id;
  }
  return pairs;
}

/** UNIT_BOUNDARY_DESCRIPTION: an open panel's share of the column, scaled so the open panels' shares average 1. CSS gives a flex column's free space only in part when the flex-grow values sum below 1, so a panel left alone with a small saved share would stop partway down; scaled, the open panels always fill the column and keep the split the user dragged. */
export function openPanelGrow(
  panels: readonly SidebarPanel[],
  weights: PanelWeights,
  id: SidebarPanelId,
): number {
  const open = panels.filter((panel) => panel.open);
  const total = open.reduce((sum, panel) => sum + weights[panel.id], 0);
  if (open.length === 0 || total <= 0) return DEFAULT_PANEL_WEIGHT;
  return (weights[id] * open.length) / total;
}

export function panelStyle(open: boolean, grow: number): CSSProperties {
  return open
    ? { flexGrow: grow, flexBasis: 0, minHeight: 0 }
    : { flex: `0 0 ${COLLAPSED_PANEL_PX}px` };
}

export function panelWeightOrDefault(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_PANEL_WEIGHT;
}

export function resizePair(
  above: PanelMeasure,
  below: PanelMeasure,
  deltaPx: number,
): { above: number; below: number } {
  const unchanged = { above: above.weight, below: below.weight };
  const totalPx = above.px + below.px;
  if (totalPx <= 0) return unchanged;

  const smallestDelta = Math.min(MIN_PANEL_PX - above.px, 0);
  const largestDelta = Math.max(below.px - MIN_PANEL_PX, 0);
  const delta = Math.min(largestDelta, Math.max(smallestDelta, deltaPx));
  const totalWeight = above.weight + below.weight;
  const aboveWeight = (totalWeight * (above.px + delta)) / totalPx;
  return { above: aboveWeight, below: totalWeight - aboveWeight };
}
