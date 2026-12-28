import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type { EgressProposalInput, EgressProposalState } from "api-server-api";
import type { ApprovalsRepository } from "../infrastructure/approvals-repository.js";
import type { PendingApprovalRow } from "../domain/types.js";
import type { EgressRuleMatcher } from "./ext-authz-gate.js";
import { auditPath } from "../../../core/audit-path.js";
import { securityLog } from "../../../core/security-log.js";
import { emit, EventType } from "../../../events.js";

export const EGRESS_PROPOSAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const EGRESS_PROPOSALS_PENDING_MAX = 20;

export interface EgressProposals {
  propose(input: EgressProposalInput): Promise<EgressProposalState>;
  status(id: string): Promise<EgressProposalState>;
}

export function proposalId(
  agentId: string,
  input: { host: string; port?: number; method: string; path: string },
): string {
  const shape = JSON.stringify([
    input.host.toLowerCase(),
    input.port ?? null,
    input.method,
    input.path,
  ]);
  const digest = createHash("sha256").update(shape).digest("hex").slice(0, 32);
  return `egressproposal:${agentId}:${digest}`;
}

function stateOf(row: PendingApprovalRow): EgressProposalState {
  if (row.status === "pending") return { id: row.id, status: "pending" };
  if (row.status === "expired") return { id: row.id, status: "expired" };
  return {
    id: row.id,
    status: row.verdict === "allow" ? "allowed" : "declined",
  };
}

function isConcrete(input: EgressProposalInput): boolean {
  return (
    input.method !== "*" &&
    !input.host.includes("*") &&
    !input.path.includes("*")
  );
}

interface AllowRule {
  host: string;
  port?: number;
  method: string;
  pathPattern: string;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: an Agent proposes an egress rule to its owner
 * before it needs it, rather than waiting for a held request that nobody may
 * be there to answer. A proposal is an approval row of type egress_proposal:
 * the owner sees the rule and the Agent's reason where waiting approvals show,
 * and only the owner's verdict writes a rule. One rule shape is one proposal,
 * so asking again joins the open one; an Agent holds a bounded number open.
 */
export function createEgressProposals(deps: {
  repo: ApprovalsRepository;
  ruleMatcher: EgressRuleMatcher;
  agentId: string;
  ownerSub: string;
  /* UNIT_BOUNDARY_DESCRIPTION: the stored parent of a sub-agent; null for every other Agent. */
  parentOf: (agentId: string) => Promise<string | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: whether one Agent's own rules let through every request an allow rule would. */
  reaches: (agentId: string) => Promise<(allow: AllowRule) => boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: whether the Agent is a Restricted Agent. Nobody can allow a rule for one, so its proposal is refused with the reason and its owner is never shown a rule that can only be declined. */
  isRestricted?: (agentId: string) => Promise<boolean>;
  now?: () => number;
}): EgressProposals {
  const now = deps.now ?? (() => Date.now());

  /* UNIT_BOUNDARY_DESCRIPTION: the parent the owner is asked for too: a sub-agent's, when its own rules do not let the whole proposed rule through. */
  async function parentAskedFor({
    host,
    port,
    method,
    path,
  }: EgressProposalInput): Promise<string | null> {
    const parentId = await deps.parentOf(deps.agentId);
    if (parentId === null) return null;
    const reached = (await deps.reaches(parentId))({
      host,
      ...(port !== undefined ? { port } : {}),
      method,
      pathPattern: path,
    });
    return reached ? null : parentId;
  }

  async function alreadyAllowed(input: EgressProposalInput): Promise<boolean> {
    if (!isConcrete(input)) return false;
    const matched = await deps.ruleMatcher.match(
      deps.agentId,
      input.host,
      input.port ?? 443,
      true,
      input.method,
      input.path,
    );
    return matched?.verdict === "allow";
  }

  return {
    async propose(input) {
      const parentAgentId = await parentAskedFor(input);
      if (parentAgentId === null && (await alreadyAllowed(input)))
        return { status: "already-allowed" };
      if (await deps.isRestricted?.(deps.agentId))
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "this agent is restricted, so nobody can allow a network rule for it and a proposal cannot help. A request to a host outside its organization waits for your owner, who approves that one request by reading it",
        });
      const id = proposalId(deps.agentId, input);
      const existing = await deps.repo.getPending(id);
      if (existing?.status === "pending") return stateOf(existing);
      const open = await deps.repo.listPendingForInstance(deps.agentId, {
        status: "pending",
        limit: 500,
      });
      if (
        open.filter(
          (r) => r.type === "egress_proposal" && r.agentId === deps.agentId,
        ).length >= EGRESS_PROPOSALS_PENDING_MAX
      ) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: `you already have ${EGRESS_PROPOSALS_PENDING_MAX} proposed rules waiting for your owner; wait for a verdict before you propose more`,
        });
      }
      const filed = await deps.repo.insertPending({
        id,
        type: "egress_proposal",
        agentId: deps.agentId,
        ownerSub: deps.ownerSub,
        sessionId: null,
        payload: {
          kind: "egress_proposal",
          host: input.host,
          ...(input.port !== undefined ? { port: input.port } : {}),
          method: input.method,
          path: input.path,
          reason: input.reason,
          ...(parentAgentId === null ? {} : { parentAgentId }),
        },
        expiresAt: new Date(now() + EGRESS_PROPOSAL_TTL_MS),
      });
      if (!filed) {
        const row = await deps.repo.getPending(id);
        if (row) return stateOf(row);
        throw new Error("the proposal could not be filed");
      }
      securityLog("info", "approval.egress_proposed", {
        category: "approval",
        actor: deps.agentId,
        actorKind: "agent",
        agentId: deps.agentId,
        correlationId: id,
        detail: {
          host: input.host,
          port: input.port ?? null,
          method: input.method,
          ...auditPath(input.path),
          parent: parentAgentId,
        },
      });
      emit({
        type: EventType.ApprovalRequested,
        approvalId: id,
        agentId: deps.agentId,
        ownerSub: deps.ownerSub,
      });
      return { id, status: "pending" };
    },

    async status(id) {
      const row = await deps.repo.getPending(id);
      if (
        !row ||
        row.agentId !== deps.agentId ||
        row.type !== "egress_proposal"
      ) {
        throw new TRPCError({ code: "NOT_FOUND", message: "no such proposal" });
      }
      return stateOf(row);
    },
  };
}
