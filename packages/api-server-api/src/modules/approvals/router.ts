import { t } from "../../trpc.js";
import {
  onAgent,
  agentTarget,
  checkAgentBinding,
  manageAgentsProcedure,
  operateAgentsProcedure,
} from "../../auth-procedures.js";
import type { AgentTarget } from "../agents/permissions.js";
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
  listForOwner: operateAgentsProcedure
    .input(approvalListForOwnerInputSchema)
    .query(({ ctx, input }) => ctx.approvals.listForOwner(input)),

  listForInstance: onAgent(
    operateAgentsProcedure,
    "view",
    approvalListForInstanceInputSchema,
    (input) => agentTarget(input.agentId),
  ).query(({ ctx, input }) => {
    checkAgentBinding(ctx, input.agentId);
    return ctx.approvals.listForInstance(input.agentId, {
      limit: input.limit,
      status: input.status,
    });
  }),

  approveOnce: onAgent(
    operateAgentsProcedure,
    "view",
    approvalApproveOnceInputSchema,
    (input) => approvalsTarget([input.id]),
  ).mutation(({ ctx, input }) => ctx.approvals.approveOnce(input.id)),

  approvePermanent: onAgent(
    operateAgentsProcedure,
    "view",
    approvalApprovePermanentInputSchema,
    (input) => approvalsTarget([input.id]),
  ).mutation(({ ctx, input }) => ctx.approvals.approvePermanent(input.id)),

  approveHost: onAgent(
    operateAgentsProcedure,
    "view",
    approvalApproveHostInputSchema,
    (input) => approvalsTarget([input.id]),
  ).mutation(({ ctx, input }) => ctx.approvals.approveHost(input.id)),

  approveForChildren: onAgent(
    manageAgentsProcedure,
    "egressRules",
    approvalApproveForChildrenInputSchema,
    (input) => approvalsTarget([input.id]),
  ).mutation(({ ctx, input }) => ctx.approvals.approveForChildren(input.id)),

  denyForever: onAgent(
    operateAgentsProcedure,
    "view",
    approvalDenyForeverInputSchema,
    (input) => approvalsTarget([input.id]),
  ).mutation(({ ctx, input }) => ctx.approvals.denyForever(input.id)),

  dismiss: onAgent(
    operateAgentsProcedure,
    "view",
    approvalDismissInputSchema,
    (input) => approvalsTarget([input.id]),
  ).mutation(({ ctx, input }) => ctx.approvals.dismiss(input.id)),

  dismissMany: onAgent(
    operateAgentsProcedure,
    "view",
    approvalDismissManyInputSchema,
    (input) => approvalsTarget(input.ids),
  ).mutation(({ ctx, input }) => ctx.approvals.dismissMany(input.ids)),
});
