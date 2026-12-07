/* UNIT_BOUNDARY_DESCRIPTION: What a procedure that acts on one Agent names: the Agent itself, or records that belong to one, from which the Agent is read. */
export type AgentTarget =
  | { kind: "agent"; agentId: string }
  | { kind: "schedules"; scheduleIds: readonly string[] }
  | { kind: "egressRule"; ruleId: string }
  | { kind: "environment"; environmentId: string }
  | { kind: "approvals"; approvalIds: readonly string[] }
  | { kind: "artifact"; artifactId: string };
