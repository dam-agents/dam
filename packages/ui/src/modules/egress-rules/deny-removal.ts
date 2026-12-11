import type { ConfirmFirst } from "./gateway-restart.js";

export type SubAgentSide = "sub-agent" | "parent" | null;

const SIDE_SENTENCE: Record<NonNullable<SubAgentSide>, string> = {
  "sub-agent": " Its parent can use that too.",
  parent: " Its sub-agents keep their own rules; this does not change them.",
};

/** UNIT_BOUNDARY_DESCRIPTION: what revoking a deny rule asks first, since it widens what the agent reaches: the host it may then reach, and, on a sub-agent, that its parent can use that too, or, on an Agent with sub-agents, that their own rules stay as they are. */
export function denyRemovalQuestion(
  host: string,
  side: SubAgentSide,
): ConfirmFirst {
  return {
    title: "Revoke a deny rule?",
    message: `This agent can then reach ${host} wherever another rule or your approval allows it.${side ? SIDE_SENTENCE[side] : ""}`,
    confirmLabel: "Revoke rule",
  };
}
