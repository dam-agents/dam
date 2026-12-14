import type { ApprovalsRepository } from "../infrastructure/approvals-repository.js";
import { getLogger } from "../../../core/logger.js";
import { formatError } from "../../../core/format-error.js";
import { emit, EventType } from "../../../events.js";
import type { SpendLimitQuestion } from "../../spend/index.js";

export interface SpendLimitQuestions {
  ask(input: {
    agentId: string;
    ownerSub: string;
    questions: readonly SpendLimitQuestion[];
  }): Promise<void>;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function spendLimitApprovalId(question: SpendLimitQuestion): string {
  return `spendlimit:${question.limitId}:${question.day}:${String(question.amountMicros)}:${String(question.extensions)}`;
}

/* UNIT_BOUNDARY_DESCRIPTION: asks the owner whether to continue each reached limit. `agentId` is the Agent that pays for the stopped work. A question about a limit set on one Agent is asked for that Agent, which is the payer or a sub-agent of it, so the owner reads the name of the Agent that reached its limit. A question about a limit for all agents is asked for the payer. */
export function createSpendLimitQuestions(deps: {
  repo: ApprovalsRepository;
}): SpendLimitQuestions {
  return {
    async ask({ agentId: payer, ownerSub, questions }) {
      for (const question of questions) {
        const id = spendLimitApprovalId(question);
        const agentId =
          "agentId" in question.scope ? question.scope.agentId : payer;
        const asked = await deps.repo
          .insertIfAbsent({
            id,
            type: "spend_limit",
            agentId,
            ownerSub,
            sessionId: null,
            payload: { kind: "spend_limit", ...question },
            expiresAt: new Date(
              Date.parse(`${question.day}T00:00:00Z`) + DAY_MS,
            ),
          })
          .catch((err: unknown) => {
            getLogger().error(
              { approvalId: id, reason: formatError(err) },
              "spend.question_not_asked",
            );
            return false;
          });
        if (asked) {
          emit({
            type: EventType.ApprovalRequested,
            approvalId: id,
            agentId,
            ownerSub,
          });
        }
      }
    },
  };
}
