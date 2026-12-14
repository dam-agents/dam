// TEST_OVERVIEW: What is reported of an Agent made from a Starter Kit, through the API: its onboarding checklist, a ticked step, the end of its onboarding, and the end of a Kit Update, done or cancelled. Each acts on the Agent the input names, with the inputs bounded as the tools bounded them, and the service refuses a report of work the platform did not start. Who may report on which Agent is held in agent-work-access.test.ts.
import { describe, expect, it, vi } from "vitest";
import type { Authenticated, KitReportsService } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import {
  agentKeyCaller,
  callerContext,
  type AccessWorld,
} from "../helpers/caller-context.js";
import { composeKitReportsForOwner } from "../../modules/starter-kits/index.js";

const COMMIT = "b".repeat(40);
const STEPS = [{ id: "repo", label: "Tell me which repository to watch" }];

function setup(caller: Authenticated, world: AccessWorld = {}) {
  const kitReports = {
    setOnboardingChecklist: vi.fn(async () => [
      { id: "repo", label: "Tell me which repository to watch", done: false },
    ]),
    completeOnboardingStep: vi.fn(async () => [
      { id: "repo", label: "Tell me which repository to watch", done: true },
    ]),
    completeOnboarding: vi.fn(async () => {}),
    reportUpdated: vi.fn(async () => {}),
    cancelUpdate: vi.fn(async () => {}),
  } satisfies KitReportsService;
  const ctx = callerContext({ kitReports }, caller, world);
  markTermsProven(ctx);
  return { api: appRouter.createCaller(ctx).starterKits, kitReports };
}

const AGENT = { agentId: "agent-a" };

async function everyReport(api: ReturnType<typeof setup>["api"]) {
  return Promise.allSettled([
    api.setOnboardingChecklist({ ...AGENT, steps: STEPS }),
    api.completeOnboardingStep({ ...AGENT, id: "repo" }),
    api.completeOnboarding(AGENT),
    api.reportUpdated({ ...AGENT, commit: COMMIT }),
    api.cancelUpdate(AGENT),
  ]);
}

function calledFor(kitReports: ReturnType<typeof setup>["kitReports"]) {
  return [
    ...kitReports.setOnboardingChecklist.mock.calls,
    ...kitReports.completeOnboardingStep.mock.calls,
    ...kitReports.completeOnboarding.mock.calls,
    ...kitReports.reportUpdated.mock.calls,
    ...kitReports.cancelUpdate.mock.calls,
  ].map((call) => (call as unknown[])[0]);
}

describe("an Agent's kit reports", () => {
  // TEST_SCENARIO: the Agent's own key reaches each report on the Agent the input names, and the checklist comes back as the service keeps it.
  it("reports on the Agent the input names", async () => {
    const { api, kitReports } = setup(
      agentKeyCaller("agent-a", ["schedules:manage"]),
    );
    const results = await everyReport(api);
    expect(results.map((r) => r.status)).toEqual(Array(5).fill("fulfilled"));
    expect(kitReports.setOnboardingChecklist).toHaveBeenCalledWith(
      "agent-a",
      STEPS,
    );
    expect(kitReports.completeOnboardingStep).toHaveBeenCalledWith(
      "agent-a",
      "repo",
    );
    expect(kitReports.reportUpdated).toHaveBeenCalledWith("agent-a", COMMIT);
    expect(calledFor(kitReports)).toEqual(Array(5).fill("agent-a"));
  });

  // TEST_SCENARIO: the inputs keep the tools' bounds: at most twenty steps, ids of at most 64 characters, and a full 40-character commit.
  it("keeps the bounds of a checklist and of a commit", async () => {
    const { api, kitReports } = setup(
      agentKeyCaller("agent-a", ["schedules:manage"]),
    );
    const many = Array.from({ length: 21 }, (_, n) => ({
      id: `s${n}`,
      label: "Step",
    }));
    await expect(
      api.setOnboardingChecklist({ ...AGENT, steps: many }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      api.completeOnboardingStep({ ...AGENT, id: "x".repeat(65) }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      api.reportUpdated({ ...AGENT, commit: "b".repeat(12) }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(calledFor(kitReports)).toEqual([]);
  });
});

describe("the kit reports service", () => {
  // TEST_SCENARIO: an Agent with no Kit Update pending cannot report or cancel one, and one already onboarded cannot set a checklist, so a report changes nothing the platform did not start.
  it("refuses a report of work that is not pending", async () => {
    const end = vi.fn(async () => {});
    const update = vi.fn(async () => null);
    const reports = composeKitReportsForOwner({
      owner: "owner-1",
      agents: {
        get: async () =>
          ({
            id: "agent-a",
            starterKit: "platform/code-reviewer@abc123",
            starterKitOnboarded: "2026-12-01T00:00:00.000Z",
          }) as never,
      },
      checklists: { readMany: async () => new Map(), update: update as never },
      markAgentOnboarded: vi.fn(async () => {}),
      marks: {
        begin: async () => {},
        end,
        skip: async () => {},
        nudge: async () => false,
      },
    });
    await expect(reports.reportUpdated("agent-a", COMMIT)).rejects.toThrow(
      "no kit update is pending on this agent",
    );
    await expect(reports.cancelUpdate("agent-a")).rejects.toThrow(
      "no kit update is pending on this agent",
    );
    await expect(
      reports.setOnboardingChecklist("agent-a", STEPS),
    ).rejects.toThrow("onboarding is already complete on this agent");
    expect(end).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});
