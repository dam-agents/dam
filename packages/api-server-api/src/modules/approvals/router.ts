import { t } from "../../trpc.js";
import {
  acrossAgents,
  actsOnAgent,
  agentTarget,
} from "../../auth-procedures.js";
import type { AgentTarget } from "../agents/agent-target.js";
import {
  approvalApproveHostInputSchema,
  approvalApproveForChildrenInputSchema,
  approvalApproveOnceInputSchema,
  approvalApprovePermanentInputSchema,
  approvalDenyForeverInputSchema,
  approvalDismissInputSchema,
  approvalDismissManyInputSchema,
  approvalListForInstanceInputSchema,
  approvalListForOwnerInputSchema,
} from "./schemas.js";

function approvalsTarget(approvalIds: readonly string[]): AgentTarget {
  return { kind: "approvals", approvalIds };
}

export const approvalsRouter = t.router({
  listForOwner: acrossAgents({ needs: "approvals:manage" })
    .input(approvalListForOwnerInputSchema)
    .query(({ ctx, input }) => ctx.approvals.listForOwner(input)),

  listForInstance: actsOnAgent({
    needs: "approvals:manage",
    input: approvalListForInstanceInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.approvals.listForInstance(input.agentId, {
      limit: input.limit,
      status: input.status,
    });
  }),

  approveOnce: actsOnAgent({
    needs: "approvals:manage",
    input: approvalApproveOnceInputSchema,
    target: (input) => approvalsTarget([input.id]),
  }).mutation(({ ctx, input }) => ctx.approvals.approveOnce(input.id)),

  approvePermanent: actsOnAgent({
    needs: "approvals:manage",
    input: approvalApprovePermanentInputSchema,
    target: (input) => approvalsTarget([input.id]),
  }).mutation(({ ctx, input }) => ctx.approvals.approvePermanent(input.id)),

  approveHost: actsOnAgent({
    needs: "approvals:manage",
    input: approvalApproveHostInputSchema,
    target: (input) => approvalsTarget([input.id]),
  }).mutation(({ ctx, input }) => ctx.approvals.approveHost(input.id)),

  approveForChildren: actsOnAgent({
    needs: "egressRules:manage",
    input: approvalApproveForChildrenInputSchema,
    target: (input) => approvalsTarget([input.id]),
  }).mutation(({ ctx, input }) => ctx.approvals.approveForChildren(input.id)),

  denyForever: actsOnAgent({
    needs: "approvals:manage",
    input: approvalDenyForeverInputSchema,
    target: (input) => approvalsTarget([input.id]),
  }).mutation(({ ctx, input }) => ctx.approvals.denyForever(input.id)),

  dismiss: actsOnAgent({
    needs: "approvals:manage",
    input: approvalDismissInputSchema,
    target: (input) => approvalsTarget([input.id]),
  }).mutation(({ ctx, input }) => ctx.approvals.dismiss(input.id)),

  dismissMany: actsOnAgent({
    needs: "approvals:manage",
    input: approvalDismissManyInputSchema,
    target: (input) => approvalsTarget(input.ids),
  }).mutation(({ ctx, input }) => ctx.approvals.dismissMany(input.ids)),
});
