import type {
  AgentsService,
  KitReportsService,
  StarterKitsService,
} from "api-server-api";
import type { OnboardingChecklistRepository } from "./infrastructure/onboarding-checklist-repository.js";
import { createKitUpdateReporter } from "./services/kit-update-reporter.js";
import type { KitUpdateMarks } from "./services/kit-updates.js";
import { createOnboardingChecklist } from "./services/onboarding-checklist.js";
import { createOnboardingMarker } from "./services/onboarding-marker.js";
import {
  createStarterKitsService,
  type StarterKitsServiceDeps,
} from "./services/starter-kits-service.js";

export function composeStarterKitsForOwner(opts: StarterKitsServiceDeps): {
  starterKits: StarterKitsService;
} {
  return { starterKits: createStarterKitsService(opts) };
}

/* UNIT_BOUNDARY_DESCRIPTION: what an Agent of this owner reports of its kit work, through the same onboarding checklist, onboarding mark and Kit Update record the platform's own kit flows use. */
export function composeKitReportsForOwner(deps: {
  owner: string;
  agents: Pick<AgentsService, "get">;
  checklists: OnboardingChecklistRepository;
  markAgentOnboarded: (agentId: string, at: string) => Promise<void>;
  marks: KitUpdateMarks;
}): KitReportsService {
  const checklist = createOnboardingChecklist({
    agents: deps.agents,
    repo: deps.checklists,
    ownerSub: deps.owner,
  });
  const markOnboarded = createOnboardingMarker({
    agents: deps.agents,
    markAgentOnboarded: deps.markAgentOnboarded,
  });
  const reporter = createKitUpdateReporter({
    agentsFor: () => deps.agents,
    marks: deps.marks,
  });
  return {
    setOnboardingChecklist: checklist.set,
    completeOnboardingStep: checklist.complete,
    completeOnboarding: (agentId) => markOnboarded(agentId, deps.owner),
    reportUpdated: (agentId, commit) =>
      reporter.report(agentId, deps.owner, commit),
    cancelUpdate: (agentId) => reporter.cancel(agentId, deps.owner),
  };
}
