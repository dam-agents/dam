// TEST_OVERVIEW: when a spend limit stops work, the owner is asked whether to continue it. The question about a limit set on one Agent is asked for that Agent, also when it is a sub-agent whose parent pays for its calls, so the card names the Agent that reached its limit. A question about a limit for all agents is asked for the Agent that pays.
import { describe, expect, it } from "vitest";

import type { ApprovalsRepository } from "../../modules/approvals/infrastructure/approvals-repository.js";
import { createSpendLimitQuestions } from "../../modules/approvals/services/spend-limit-questions.js";
import type { SpendLimitQuestion } from "../../modules/spend/index.js";

const question = (
  limitId: string,
  scope: SpendLimitQuestion["scope"],
): SpendLimitQuestion => ({
  limitId,
  scope,
  unit: "usd",
  day: "2026-12-10",
  amountMicros: 2_000_000,
  extensions: 0,
});

describe("spend limit questions", () => {
  // TEST_SCENARIO: builder pays for tester's calls. tester's own limit, tester's limit on one Connection, builder's limit and the owner's limit for all agents are all reached. Each question is asked for the Agent its limit is set on; the one for all agents is asked for builder, the payer.
  it("asks about a limit for the Agent it is set on", async () => {
    const asked: [string, string][] = [];
    const questions = createSpendLimitQuestions({
      repo: {
        insertIfAbsent: async (row: { id: string; agentId: string }) => {
          asked.push([row.id.split(":")[1] ?? "", row.agentId]);
          return true;
        },
      } as unknown as ApprovalsRepository,
    });

    await questions.ask({
      agentId: "builder",
      ownerSub: "ada",
      questions: [
        question("testers", { kind: "agent", agentId: "tester" }),
        question("testers-on-key", {
          kind: "connection",
          agentId: "tester",
          connectionId: "conn-key",
        }),
        question("builders", { kind: "agent", agentId: "builder" }),
        question("all-agents", { kind: "owner" }),
        question("all-agents-on-key", {
          kind: "owner-connection",
          connectionId: "conn-key",
        }),
      ],
    });

    expect(asked).toEqual([
      ["testers", "tester"],
      ["testers-on-key", "tester"],
      ["builders", "builder"],
      ["all-agents", "builder"],
      ["all-agents-on-key", "builder"],
    ]);
  });
});
