import type { AgentView } from "../../../../types.js";

const MOST_RECENT_COUNT = 3;

export interface PickerSection {
  label: string;
  agents: readonly AgentView[];
  /* UNIT_BOUNDARY_DESCRIPTION: a section of agents that cannot be connected here, shown greyed out under the others with why, once, so the person sees them and learns the reason rather than missing them. */
  unavailable?: string;
}

function matchesAgentQuery(agent: AgentView, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return (
    agent.name.toLowerCase().includes(needle) ||
    (agent.description ?? "").toLowerCase().includes(needle)
  );
}

export function pickerSections(
  agents: readonly AgentView[],
  query: string,
  apart?: {
    label: string;
    reason: string;
    holds: (agent: AgentView) => boolean;
  },
): PickerSection[] {
  const matching = agents.filter((agent) => matchesAgentQuery(agent, query));
  const newestFirst = matching
    .filter((agent) => !apart?.holds(agent))
    .sort(byCreatedAtDesc);
  const setAside = apart ? matching.filter(apart.holds).sort(byName) : [];
  return [
    { label: "Most recent", agents: newestFirst.slice(0, MOST_RECENT_COUNT) },
    {
      label: "A – Z",
      agents: newestFirst.slice(MOST_RECENT_COUNT).sort(byName),
    },
    ...(apart
      ? [{ label: apart.label, agents: setAside, unavailable: apart.reason }]
      : []),
  ].filter((section) => section.agents.length > 0);
}

function byCreatedAtDesc(a: AgentView, b: AgentView): number {
  const left = a.createdAt ?? "";
  const right = b.createdAt ?? "";
  if (left === right) return 0;
  return left > right ? -1 : 1;
}

function byName(a: AgentView, b: AgentView): number {
  return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
}
