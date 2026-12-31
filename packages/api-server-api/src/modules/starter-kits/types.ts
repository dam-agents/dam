import type { z } from "zod";
import type { avatarSchema } from "../agents/schemas.js";
import type { Agent } from "../agents/types.js";
import type { SkillEntriesApplyResult } from "../skills/types.js";
import type {
  starterKitApplyInputSchema,
  starterKitApplyToAgentInputSchema,
  resolvedSkillSchema,
  starterKitCatalogEntrySchema,
  starterKitConnectionRequirementSchema,
  starterKitEntryPublisherSchema,
  starterKitEgressRuleSchema,
  onboardingStepSchema,
  starterKitScheduleOverrideSchema,
  starterKitScheduleSchema,
  starterKitSchema,
  seedStampSchema,
  kitUpdatePendingSchema,
} from "./schemas.js";

export type StarterKitConnectionRequirement = z.infer<
  typeof starterKitConnectionRequirementSchema
>;
export type ResolvedSkill = z.infer<typeof resolvedSkillSchema>;
export type StarterKitSchedule = z.infer<typeof starterKitScheduleSchema>;
export type StarterKitScheduleOverride = z.infer<
  typeof starterKitScheduleOverrideSchema
>;
export type OnboardingStep = z.infer<typeof onboardingStepSchema>;
export type StarterKitEgressRule = z.infer<typeof starterKitEgressRuleSchema>;
export type StarterKit = z.infer<typeof starterKitSchema>;

export type ResolvedStarterKit = Omit<StarterKit, "seed" | "avatar"> & {
  seed?: NonNullable<StarterKit["seed"]> & { url: string };
  avatar?: z.infer<typeof avatarSchema>;
};
export type StarterKitCatalogEntry = z.infer<
  typeof starterKitCatalogEntrySchema
>;
export type StarterKitApplyInput = z.infer<typeof starterKitApplyInputSchema>;
export type StarterKitApplyToAgentInput = z.infer<
  typeof starterKitApplyToAgentInputSchema
>;
export type StarterKitEntryPublisher = z.infer<
  typeof starterKitEntryPublisherSchema
>;

export type StarterKitPublisher =
  { kind: "team" } | ({ kind: "user" } & StarterKitEntryPublisher);

export interface StarterKitView extends ResolvedStarterKit {
  catalog: string;
  version: string;
  source: string;
  skillsInKit: ResolvedSkill[];
  publisher?: StarterKitPublisher;
  link?: { url: string };
  /**
   * UNIT_BOUNDARY_DESCRIPTION: the digest of the kit this view shows, seed
   * commit included, so an apply can name the resolution a person looked at
   * instead of whatever the catalog or the repository holds at apply time.
   */
  reviewedDigest?: string;
}

export interface StarterKitApplyResult {
  agent: Agent;
  skills: SkillEntriesApplyResult | null;
  skillsError: string | null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: a part of a kit that only a create sets, which
 * an apply to an existing Agent leaves as the Agent has it, with what the kit
 * asks for: `storage` its workspace size, `harness` the harnesses it runs on,
 * `egress-preset` its egress preset, `default-model` the model it starts on.
 */
export interface StarterKitPartKept {
  part: "storage" | "harness" | "egress-preset" | "default-model";
  kit: string;
}

export interface StarterKitApplyToAgentResult extends StarterKitApplyResult {
  kept: StarterKitPartKept[];
}

export type SeedStamp = z.infer<typeof seedStampSchema>;
export type KitUpdatePending = z.infer<typeof kitUpdatePendingSchema>;

export type KitUpdateState =
  | "up-to-date"
  | "available"
  | "pending"
  | "skipped"
  | "onboarding"
  | "unreachable";

export interface KitUpdateStatus {
  agentId: string;
  state: KitUpdateState;
  current: string;
  latest: string | null;
  pending: KitUpdatePending | null;
}

export interface KitUpdateCommit {
  sha: string;
  subject: string;
}

export interface KitUpdateChanges {
  from: string;
  to: string;
  compareUrl: string;
  versionFrom: string | null;
  versionTo: string | null;
  changelog: string | null;
  commits: KitUpdateCommit[] | null;
  totalCommits: number | null;
}

export interface FeaturedKitAddress {
  catalog: string;
  id: string;
}

export interface StarterKitsService {
  list: () => Promise<StarterKitView[]>;
  featured: () => Promise<FeaturedKitAddress[]>;
  get: (catalog: string, id: string) => Promise<StarterKitView | null>;
  inspect: (url: string) => Promise<StarterKitView>;
  apply: (input: StarterKitApplyInput) => Promise<StarterKitApplyResult>;
  applyToAgent: (
    input: StarterKitApplyToAgentInput,
  ) => Promise<StarterKitApplyToAgentResult>;
  markOnboarded: (agentId: string) => Promise<void>;
  updates: () => Promise<KitUpdateStatus[]>;
  updateChanges: (agentId: string) => Promise<KitUpdateChanges | null>;
  startUpdate: (agentId: string) => Promise<KitUpdateStatus>;
  skipUpdate: (agentId: string) => Promise<KitUpdateStatus>;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: What is reported of the kit work the platform
 * gave an Agent made from a Starter Kit, each on that one Agent: the checklist of
 * what its onboarding needs from the person, each step the person has done,
 * the end of its onboarding, which lets its schedules run, and the end of a
 * Kit Update the person started, done or cancelled. Each refuses an Agent
 * with no such work pending.
 */
export interface KitReportsService {
  setOnboardingChecklist: (
    agentId: string,
    steps: readonly { id: string; label: string }[],
  ) => Promise<OnboardingStep[]>;
  completeOnboardingStep: (
    agentId: string,
    id: string,
  ) => Promise<OnboardingStep[]>;
  completeOnboarding: (agentId: string) => Promise<void>;
  reportUpdated: (agentId: string, commit: string) => Promise<void>;
  cancelUpdate: (agentId: string) => Promise<void>;
}

export function requirementAccepts(
  requirement: { accepts: readonly string[] },
  templateId: string,
  familyId?: string,
): boolean {
  return (
    requirement.accepts.includes(templateId) ||
    (familyId !== undefined && requirement.accepts.includes(familyId))
  );
}

export function resolveKitSchedulePrecheck(
  declared: string | undefined,
  override: string | null | undefined,
): string | undefined {
  if (override === null) return undefined;
  return override ?? declared;
}
