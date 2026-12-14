import type { AgentView } from "../../../types.js";

/* UNIT_BOUNDARY_DESCRIPTION: who disabled the Agent and on which day, as the platform recorded it: "owner" or an Agent Editor's email. A disable recorded with neither reads as plainly disabled. */
export function disabledHeadline(
  agent: Pick<AgentView, "name" | "disabledBy" | "disabledAt">,
): string {
  if (!agent.disabledBy) return `${agent.name} is disabled.`;
  const day = agent.disabledAt
    ? ` on ${new Date(agent.disabledAt).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
      })}`
    : "";
  return `${agent.name} was disabled by ${agent.disabledBy}${day}.`;
}
