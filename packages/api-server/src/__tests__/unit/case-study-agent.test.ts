// TEST_OVERVIEW: What an Agent does with case studies through the API with its own key: it submits its own edition and reads its own baseline, on itself only, and reads the editions released across the install only while its owner carries the inspector role. A person, the owner included, and a parent on its sub-agent's behalf are refused; the key needs `artifacts:manage` to submit and `caseStudies:read` to read.
import { describe, expect, it, vi } from "vitest";
import type { Authenticated, CaseStudyEdition } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import {
  agentKeyCaller,
  callerContext,
  signedIn,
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
  // TEST_SCENARIO: the Agent's own key submits its own edition, stamped with its own image, and reads its own baseline; neither names an Agent.
  it("submits and reads the baseline of the Agent the key belongs to", async () => {
    const { api, submissions } = setup(ownKey);
    await expect(api.submit(SUBMISSION)).resolves.toEqual({
      id: "ed-agent-a",
      editionWeekStart: "2026-12-07",
      status: "pending",
    });
    expect(submissions.submit).toHaveBeenCalledWith(
      "agent-a",
      SUBMISSION,
      "image-of-agent-a",
    );
    await expect(api.baseline()).resolves.toEqual({ edition: null });
    expect(submissions.baseline).toHaveBeenCalledWith(
      "agent-a",
      expect.any(Function),
    );
  });

  // TEST_SCENARIO: a person is refused, signed in as the owner; a parent's key holding the permissions on its sub-agent submits only its own edition; a key without `artifacts:manage` submits nothing.
  it("refuses every caller but the Agent itself", async () => {
    const owner = setup(signedIn("owner-1"), { inspector: true });
    await expect(owner.api.submit(SUBMISSION)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(owner.api.baseline()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(owner.api.released({})).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(owner.submissions.submit).not.toHaveBeenCalled();
    expect(owner.inspection.list).not.toHaveBeenCalled();

    const parent = setup(
      agentKeyCaller("builder", ["artifacts:manage"], {
        subAgents: ["artifacts:manage", "caseStudies:read"],
      }),
      { world: { parents: { tester: "builder" } } },
    );
    await parent.api.submit(SUBMISSION);
    expect(parent.submissions.submit.mock.calls.map((c) => c[0])).toEqual([
      "builder",
    ]);

    const readOnly = setup(agentKeyCaller("agent-a", ["caseStudies:read"]));
    await expect(readOnly.api.submit(SUBMISSION)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(readOnly.submissions.submit).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the released editions of the install are read only while the Agent's owner carries the inspector role; every other Agent is refused and nothing is read.
  it("reads released editions only for an inspector's Agent", async () => {
    const refused = setup(ownKey, { inspector: false });
    await expect(refused.api.released({})).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: INSPECTION_REFUSED,
    });
    await expect(
      refused.api.releasedEdition({ id: EDITION.id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: INSPECTION_REFUSED });
    expect(refused.carriesInspectorRole).toHaveBeenCalledWith("owner-1");
    expect(refused.inspection.list).not.toHaveBeenCalled();
    expect(refused.inspection.get).not.toHaveBeenCalled();

    const inspector = setup(ownKey, { inspector: true });
    await expect(
      inspector.api.released({ week_of: "2026-12-02" }),
    ).resolves.toEqual({ editions: [EDITION] });
    expect(inspector.inspection.list).toHaveBeenCalledWith({
      since: undefined,
      weekOf: new Date("2026-12-02"),
      agentId: undefined,
    });
    await expect(
      inspector.api.releasedEdition({ id: EDITION.id }),
    ).resolves.toEqual({ edition: EDITION });
    await expect(
      inspector.api.releasedEdition({ id: "ed-unknown" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  // TEST_SCENARIO: an inspector's Agent whose key the owner narrowed to leave out `caseStudies:read` reads nothing.
  it("refuses an inspector's Agent without caseStudies:read", async () => {
    const narrowed = setup(agentKeyCaller("agent-a", ["artifacts:manage"]), {
      inspector: true,
    });
    await expect(narrowed.api.released({})).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(narrowed.api.baseline()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(narrowed.inspection.list).not.toHaveBeenCalled();
  });
});
