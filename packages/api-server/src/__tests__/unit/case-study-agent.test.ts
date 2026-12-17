// TEST_OVERVIEW: What is done with an Agent's case studies through the API: its edition is submitted, stamped with its own image, and its baseline read, on the Agent the input names, and the editions released across the install are read only while that Agent's owner carries the inspector role. Who may call each on which Agent is held in agent-work-access.test.ts.
import { describe, expect, it, vi } from "vitest";
import type { Authenticated, CaseStudyEdition } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import {
  agentKeyCaller,
  callerContext,
  type AccessWorld,
} from "../helpers/caller-context.js";
import { createCaseStudyAgent } from "../../modules/case-studies/services/agent-service.js";
import { INSPECTION_REFUSED } from "../../modules/case-studies/index.js";

const EDITION: CaseStudyEdition = {
  id: "ed-1",
  agentId: "agent-z",
  editionWeekStart: "2026-11-30",
  windowStart: "2026-11-30",
  windowEnd: "2026-12-06",
  status: "released",
  harnessImage: null,
  artifactId: null,
  contentChars: 4,
  contentSource: "submitted",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  content: "Done",
};

const SUBMISSION = {
  content: "What changed this week",
  window_start: "2026-12-07",
  window_end: "2026-12-11",
};

function setup(
  caller: Authenticated,
  options: { inspector?: boolean; world?: AccessWorld } = {},
) {
  const submissions = {
    submit: vi.fn(async (agentId: string) => ({
      id: `ed-${agentId}`,
      editionWeekStart: "2026-12-07",
      status: "pending" as const,
    })),
    baseline: vi.fn(async () => null),
  };
  const inspection = {
    list: vi.fn(async () => [EDITION]),
    get: vi.fn(async (id: string) => (id === EDITION.id ? EDITION : null)),
  };
  const carriesInspectorRole = vi.fn(async () => options.inspector ?? false);
  const caseStudyAgent = createCaseStudyAgent({
    owner: "owner-1",
    submissions,
    inspection,
    carriesInspectorRole,
    agentImage: async (agentId) => `image-of-${agentId}`,
    isRestrictedAgent: async (agentId) => agentId === "vault",
    readArtifactText: async () => null,
  });
  const ctx = callerContext({ caseStudyAgent }, caller, options.world);
  markTermsProven(ctx);
  return {
    api: appRouter.createCaller(ctx).caseStudies,
    submissions,
    inspection,
    carriesInspectorRole,
  };
}

const ownKey = agentKeyCaller("agent-a", [
  "artifacts:manage",
  "caseStudies:read",
]);

describe("an Agent's case studies", () => {
  // TEST_SCENARIO: a Restricted Agent submits no case study, so none of it is ever there to release; nothing reaches the submissions.
  it("refuses the submission of a Restricted Agent", async () => {
    const { api, submissions } = setup(
      agentKeyCaller("vault", ["artifacts:manage"]),
    );
    await expect(
      api.submit({ ...SUBMISSION, agentId: "vault" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(submissions.submit).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the Agent's own key submits the edition of the Agent the input names, stamped with that Agent's image and without the Agent in what is stored, and reads its baseline.
  it("submits and reads the baseline of the Agent the input names", async () => {
    const { api, submissions } = setup(ownKey);
    await expect(
      api.submit({ ...SUBMISSION, agentId: "agent-a" }),
    ).resolves.toEqual({
      id: "ed-agent-a",
      editionWeekStart: "2026-12-07",
      status: "pending",
    });
    expect(submissions.submit).toHaveBeenCalledWith(
      "agent-a",
      SUBMISSION,
      "image-of-agent-a",
    );
    await expect(api.baseline({ agentId: "agent-a" })).resolves.toEqual({
      edition: null,
    });
    expect(submissions.baseline).toHaveBeenCalledWith(
      "agent-a",
      expect.any(Function),
    );
  });

  // TEST_SCENARIO: the released editions of the install are read only while the Agent's owner carries the inspector role; every other Agent is refused and nothing is read.
  it("reads released editions only for an inspector's Agent", async () => {
    const refused = setup(ownKey, { inspector: false });
    await expect(
      refused.api.released({ agentId: "agent-a" }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: INSPECTION_REFUSED,
    });
    await expect(
      refused.api.releasedEdition({ agentId: "agent-a", id: EDITION.id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: INSPECTION_REFUSED });
    expect(refused.carriesInspectorRole).toHaveBeenCalledWith("owner-1");
    expect(refused.inspection.list).not.toHaveBeenCalled();
    expect(refused.inspection.get).not.toHaveBeenCalled();

    const inspector = setup(ownKey, { inspector: true });
    await expect(
      inspector.api.released({ agentId: "agent-a", week_of: "2026-12-02" }),
    ).resolves.toEqual({ editions: [EDITION] });
    expect(inspector.inspection.list).toHaveBeenCalledWith({
      since: undefined,
      weekOf: new Date("2026-12-02"),
      agentId: undefined,
    });
    await expect(
      inspector.api.releasedEdition({ agentId: "agent-a", id: EDITION.id }),
    ).resolves.toEqual({ edition: EDITION });
    await expect(
      inspector.api.releasedEdition({ agentId: "agent-a", id: "ed-unknown" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  // TEST_SCENARIO: an inspector's Agent whose key the owner narrowed to leave out `caseStudies:read` reads nothing.
  it("refuses an inspector's Agent without caseStudies:read", async () => {
    const narrowed = setup(agentKeyCaller("agent-a", ["artifacts:manage"]), {
      inspector: true,
    });
    await expect(
      narrowed.api.released({ agentId: "agent-a" }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      narrowed.api.baseline({ agentId: "agent-a" }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(narrowed.inspection.list).not.toHaveBeenCalled();
  });
});
