import type { AgentAccess } from "api-server-api";

export const EDITORS_TOOLTIP_MAX = 5;

const editorCount = (count: number) =>
  `${count} editor${count === 1 ? "" : "s"}`;

/* UNIT_BOUNDARY_DESCRIPTION: the Editor List the viewer is shown: an owner and an editor read it; an Agent reading itself is shown none. */
export function editorsOf(access: AgentAccess): readonly string[] {
  return "editors" in access ? access.editors : [];
}

export function isSharedAgent(agent: { access: AgentAccess }): boolean {
  return editorsOf(agent.access).length > 0;
}

export function isOwnAgent(agent: { access: AgentAccess }): boolean {
  return agent.access.role === "owner";
}

export function editorsTooltip(editors: readonly string[]): {
  title: string;
  shown: readonly string[];
  more: number;
} {
  return {
    title: `Shared with ${editorCount(editors.length)}`,
    shown: editors.slice(0, EDITORS_TOOLTIP_MAX),
    more: Math.max(0, editors.length - EDITORS_TOOLTIP_MAX),
  };
}

export function peopleSummary(access: AgentAccess): string {
  const count = editorsOf(access).length;
  if (access.role === "editor") return `Owner + ${editorCount(count)}`;
  return count === 0 ? "Only you" : editorCount(count);
}

export function ownerLine(ownerEmail: string | null): string {
  return `Owned by ${ownerEmail ?? "a former user"} · you're an editor`;
}
