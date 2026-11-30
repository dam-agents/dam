import {
  browserStorage,
  type KeyValueStore,
  safeGetItem,
  safeRemoveItem,
  safeSetItem,
} from "../../../lib/safe-storage.js";
import type { Dock } from "./dock.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: what one Agent's chat had open, as this person
 * left it in this browser: its Files and Artifacts sections, the phone's
 * Processes section, and the Agent's own panel docked beside the
 * conversation. A field left out holds its default.
 */
export interface AgentPanels {
  files?: boolean;
  artifacts?: boolean;
  processesSection?: boolean;
  dock?: AgentDockKind;
}

export type AgentDockKind = "browser" | "changes" | "processes";

export type AgentPanelsMap = Readonly<Record<string, AgentPanels>>;

export type AgentSectionId = "files" | "artifacts" | "processesSection";

export const AGENT_PANELS_STORAGE_KEY = "platform-agent-panels";

/* UNIT_BOUNDARY_DESCRIPTION: the global flags these sections had before they were kept per Agent; they are removed, not carried over, so every Agent starts closed. */
const LEGACY_PANEL_KEYS = [
  "platform-files-open",
  "platform-artifacts-open",
  "platform-processes-open",
] as const;

const SECTION_DEFAULT: Record<AgentSectionId, boolean> = {
  files: false,
  artifacts: false,
  processesSection: true,
};

const DOCK_KINDS: ReadonlySet<string> = new Set<AgentDockKind>([
  "browser",
  "changes",
  "processes",
]);

function parseEntry(raw: unknown): AgentPanels | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return null;
  const entry = raw as Record<string, unknown>;
  const panels: AgentPanels = {};
  for (const id of Object.keys(SECTION_DEFAULT) as AgentSectionId[]) {
    if (typeof entry[id] === "boolean") panels[id] = entry[id];
  }
  if (typeof entry.dock === "string" && DOCK_KINDS.has(entry.dock))
    panels.dock = entry.dock as AgentDockKind;
  return panels;
}

export function readAgentPanels(
  store: KeyValueStore = browserStorage,
): AgentPanelsMap {
  const raw = safeGetItem(store, AGENT_PANELS_STORAGE_KEY);
  if (raw === null) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return {};
  const map: Record<string, AgentPanels> = {};
  for (const [agentId, value] of Object.entries(parsed)) {
    const entry = parseEntry(value);
    if (entry) map[agentId] = entry;
  }
  return map;
}

export function writeAgentPanels(
  map: AgentPanelsMap,
  store: KeyValueStore = browserStorage,
): void {
  safeSetItem(store, AGENT_PANELS_STORAGE_KEY, JSON.stringify(map));
}

export function dropLegacyPanelKeys(
  store: KeyValueStore = browserStorage,
): void {
  for (const key of LEGACY_PANEL_KEYS) safeRemoveItem(store, key);
}

export function sectionOpen(
  map: AgentPanelsMap,
  agentId: string | null,
  id: AgentSectionId,
): boolean {
  const stored = agentId === null ? undefined : map[agentId]?.[id];
  return stored ?? SECTION_DEFAULT[id];
}

export function withAgentPanels(
  map: AgentPanelsMap,
  agentId: string,
  patch: AgentPanels,
): AgentPanelsMap {
  const current = map[agentId];
  const keys = Object.keys(patch) as (keyof AgentPanels)[];
  if (keys.every((key) => current?.[key] === patch[key])) return map;
  const next: AgentPanels = { ...current, ...patch };
  for (const key of Object.keys(next) as (keyof AgentPanels)[]) {
    if (next[key] === undefined) delete next[key];
  }
  return { ...map, [agentId]: next };
}

export function withoutAgent(
  map: AgentPanelsMap,
  agentId: string,
): AgentPanelsMap {
  if (!(agentId in map)) return map;
  const next = { ...map };
  delete next[agentId];
  return next;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: what the docked slot leaves to remember for the
 * Agent: the kind of an Agent's own panel (browser, changes, processes), or
 * nothing for an empty slot or a single item (a file, an artifact, a
 * process's output, a delegation), which may be gone when the person comes
 * back.
 */
export function rememberedDock(dock: Dock | null): AgentDockKind | undefined {
  if (dock === null) return undefined;
  switch (dock.kind) {
    case "browser":
    case "changes":
    case "processes":
      return dock.kind;
    default:
      return undefined;
  }
}

export function restoredDock(
  map: AgentPanelsMap,
  agentId: string,
): Dock | null {
  const kind = map[agentId]?.dock;
  return kind ? { kind, agentId } : null;
}
