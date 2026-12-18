import { TRPCError } from "@trpc/server";
import type { CaseStudyAgentService } from "api-server-api";
import { securityLog } from "../../../core/security-log.js";
import type { CaseStudyInspectionService } from "./inspection-service.js";
import type { CaseStudySubmissionsService } from "./submissions-service.js";

export const RESTRICTED_SUBMISSION_REFUSED =
  "This agent is restricted, so it submits no case study: what it holds stays inside it.";

export const INSPECTION_REFUSED =
  "Reading released case studies is for an agent whose owner carries the platform's inspector role.";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The case study calls of an Agent on itself, for
 * one owner. A submission and an inspection are written to the security log
 * as the Agent's. The released editions of the install are read only when
 * the owner carries the inspector role at the moment of the call; every other
 * Agent is refused, and its refusal is logged too. A Restricted Agent submits
 * nothing, so no edition of it is ever there to release.
 */
export function createCaseStudyAgent(deps: {
  owner: string;
  submissions: CaseStudySubmissionsService;
  inspection: CaseStudyInspectionService;
  carriesInspectorRole: (sub: string) => Promise<boolean>;
  agentImage: (agentId: string) => Promise<string | null>;
  isRestrictedAgent: (agentId: string) => Promise<boolean>;
  readArtifactText: (artifactId: string) => Promise<string | null>;
}): CaseStudyAgentService {
  async function inspector(agentId: string, call: string): Promise<void> {
    if (await deps.carriesInspectorRole(deps.owner)) return;
    securityLog("warn", "case_study.inspect.deny", {
      category: "privileged",
      actor: agentId,
      actorKind: "agent",
      agentId,
      decision: "deny",
      reason: "missing-inspector-role",
      target: call,
    });
    throw new TRPCError({ code: "FORBIDDEN", message: INSPECTION_REFUSED });
  }

  return {
    async submit(agentId, input) {
      if (await deps.isRestrictedAgent(agentId)) {
        securityLog("warn", "case_study.submit.deny", {
          category: "resource",
          actor: agentId,
          actorKind: "agent",
          agentId,
          decision: "deny",
          result: "failure",
          reason: "agent-restricted",
        });
        throw new TRPCError({
          code: "FORBIDDEN",
          message: RESTRICTED_SUBMISSION_REFUSED,
        });
      }
      const harnessImage = await deps.agentImage(agentId);
      try {
        const receipt = await deps.submissions.submit(
          agentId,
          input,
          harnessImage,
        );
        securityLog("info", "case_study.submitted", {
          category: "resource",
          actor: agentId,
          actorKind: "agent",
          agentId,
          result: "success",
          detail: {
            editionId: receipt.id,
            editionWeekStart: receipt.editionWeekStart,
            contentChars: input.content.length,
          },
        });
        return receipt;
      } catch (err) {
        securityLog("warn", "case_study.submitted", {
          category: "resource",
          actor: agentId,
          actorKind: "agent",
          agentId,
          result: "failure",
          detail: { contentChars: input.content.length },
        });
        throw err;
      }
    },

    baseline: (agentId) =>
      deps.submissions.baseline(agentId, deps.readArtifactText),

    async released(agentId, filter) {
      await inspector(agentId, "caseStudies.released");
      const editions = await deps.inspection.list(filter);
      securityLog("info", "case_study.inspect", {
        category: "privileged",
        actor: agentId,
        actorKind: "agent",
        agentId,
        result: "success",
        detail: { call: "caseStudies.released", count: editions.length },
      });
      return editions;
    },

    async releasedEdition(agentId, id) {
      await inspector(agentId, "caseStudies.releasedEdition");
      const edition = await deps.inspection.get(id);
      securityLog("info", "case_study.inspect", {
        category: "privileged",
        actor: agentId,
        actorKind: "agent",
        agentId,
        result: edition ? "success" : "failure",
        detail: { call: "caseStudies.releasedEdition", editionId: id },
      });
      if (!edition)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `no released edition ${id}`,
        });
      return edition;
    },
  };
}
