import type {
  ApprovalPayload,
  ApprovalStatus,
  ApprovalType,
  ApprovalVerdict,
  OwnerRoute,
} from "api-server-api";

export interface PendingApprovalRow {
  id: string;
  type: ApprovalType;
  agentId: string;
  ownerSub: string;
  sessionId: string | null;
  payload: ApprovalPayload;
  createdAt: Date;
  expiresAt: Date;
  resolvedAt: Date | null;
  verdict: ApprovalVerdict | null;
  decidedBy: string | null;
  status: ApprovalStatus;
  deliveredAt: Date | null;
  ownerRoute?: OwnerRoute | null;
}

/* UNIT_BOUNDARY_DESCRIPTION: every Agent an answer to one approval is about: the Agent that asked, and the parent the approval names when the owner must allow for both. Whoever answers must be allowed to on each of them. */
export function agentsAnsweredFor({
  agentId,
  payload,
}: Pick<PendingApprovalRow, "agentId" | "payload">): readonly string[] {
  return "parentAgentId" in payload && payload.parentAgentId !== undefined
    ? [agentId, payload.parentAgentId]
    : [agentId];
}
