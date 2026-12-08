import { t } from "../../trpc.js";
import { onAgents, onAgent, agentRef } from "../../access-procedures.js";
import type { AgentRef } from "../access/targets.js";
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

function approvalsTarget(approvalIds: readonly string[]): AgentRef {
  return { kind: "approvals", approvalIds };
}

export const approvalsRouter = t.router({
  listForOwner: onAgents({ permission: "approvals:manage" })
    .input(approvalListForOwnerInputSchema)
    .query(({ ctx, input }) => ctx.approvals.listForOwner(input)),

  listForInstance: onAgent({
    permission: "approvals:manage",
    input: approvalListForInstanceInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.approvals.listForInstance(input.agentId, {
      limit: input.limit,
      status: input.status,
    });
  }),

  approveOnce: onAgent({
    permission: "approvals:manage",
    input: approvalApproveOnceInputSchema,
    agent: (input) => approvalsTarget([input.id]),
  }).mutation(({ ctx, input }) => ctx.approvals.approveOnce(input.id)),

  approvePermanent: onAgent({
    permission: "approvals:manage",
    input: approvalApprovePermanentInputSchema,
    agent: (input) => approvalsTarget([input.id]),
  }).mutation(({ ctx, input }) => ctx.approvals.approvePermanent(input.id)),

  approveHost: onAgent({
    permission: "approvals:manage",
    input: approvalApproveHostInputSchema,
    agent: (input) => approvalsTarget([input.id]),
  }).mutation(({ ctx, input }) => ctx.approvals.approveHost(input.id)),

  approveForChildren: onAgent({
    permission: "egressRules:manage",
    input: approvalApproveForChildrenInputSchema,
    agent: (input) => approvalsTarget([input.id]),
  }).mutation(({ ctx, input }) => ctx.approvals.approveForChildren(input.id)),

  denyForever: onAgent({
    permission: "approvals:manage",
    input: approvalDenyForeverInputSchema,
    agent: (input) => approvalsTarget([input.id]),
  }).mutation(({ ctx, input }) => ctx.approvals.denyForever(input.id)),

  dismiss: onAgent({
    permission: "approvals:manage",
    input: approvalDismissInputSchema,
    agent: (input) => approvalsTarget([input.id]),
  }).mutation(({ ctx, input }) => ctx.approvals.dismiss(input.id)),

  dismissMany: onAgent({
    permission: "approvals:manage",
    input: approvalDismissManyInputSchema,
    agent: (input) => approvalsTarget(input.ids),
  }).mutation(({ ctx, input }) => ctx.approvals.dismissMany(input.ids)),
});
