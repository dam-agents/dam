import type { z } from "zod";
import type {
  caseStudyContentSourceSchema,
  caseStudyInspectionFilterSchema,
  caseStudyStatusSchema,
  caseStudySubmitInputSchema,
} from "./schemas.js";

export type CaseStudyStatus = z.infer<typeof caseStudyStatusSchema>;

export type CaseStudyContentSource = z.infer<
  typeof caseStudyContentSourceSchema
>;

export type CaseStudySubmitInput = z.infer<typeof caseStudySubmitInputSchema>;

export type CaseStudyInspectionFilterInput = z.infer<
  typeof caseStudyInspectionFilterSchema
>;

export interface CaseStudyInspectionFilter {
  since?: Date;
  weekOf?: Date;
  agentId?: string;
}

export interface CaseStudyEditionSummary {
  id: string;
  agentId: string;
  editionWeekStart: string;
  windowStart: string;
  windowEnd: string;
  status: CaseStudyStatus;
  harnessImage: string | null;
  artifactId: string | null;
  contentChars: number;
  contentSource: CaseStudyContentSource;
  createdAt: string;
  updatedAt: string;
}

export interface CaseStudyEdition extends CaseStudyEditionSummary {
  content: string;
}

export interface CaseStudiesService {
  list(): Promise<CaseStudyEditionSummary[]>;
  get(id: string): Promise<CaseStudyEdition>;
  release(id: string): Promise<CaseStudyEditionSummary>;
}

export interface CaseStudySubmissionReceipt {
  id: string;
  editionWeekStart: string;
  status: "pending";
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: What an Agent does with case studies on itself
 * alone: submit this week's edition, which only its owner sees until the
 * owner releases it; read its last edition before this week, the baseline of
 * the next; and, only when its owner carries the platform's inspector role,
 * read the editions released across the install. A refused inspection reads
 * as forbidden.
 */
export interface CaseStudyAgentService {
  submit(
    agentId: string,
    input: CaseStudySubmitInput,
  ): Promise<CaseStudySubmissionReceipt>;
  baseline(agentId: string): Promise<CaseStudyEdition | null>;
  released(
    agentId: string,
    filter: CaseStudyInspectionFilter,
  ): Promise<CaseStudyEditionSummary[]>;
  releasedEdition(agentId: string, id: string): Promise<CaseStudyEdition>;
}
