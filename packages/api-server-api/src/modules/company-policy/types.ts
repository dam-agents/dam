import type { z } from "zod";
import type {
  companyPolicySaveInputSchema,
  companyPolicySchema,
  companyRuleInputSchema,
  companyRuleOperationSchema,
  companyRuleSchema,
  companyRulesForAgentInputSchema,
  companyRulesForAgentSchema,
} from "./schemas.js";

export type CompanyPolicy = z.infer<typeof companyPolicySchema>;
export type CompanyRule = z.infer<typeof companyRuleSchema>;
export type CompanyRuleInput = z.infer<typeof companyRuleInputSchema>;
export type CompanyRuleOperation = z.infer<typeof companyRuleOperationSchema>;
export type CompanyRulesForAgent = z.infer<typeof companyRulesForAgentSchema>;
export type CompanyRulesForAgentInput = z.infer<
  typeof companyRulesForAgentInputSchema
>;
export type CompanyPolicySaveInput = z.infer<
  typeof companyPolicySaveInputSchema
>;

// UNIT_BOUNDARY_DESCRIPTION: the Operator's hold on the company security policy: plain-language rules written once for every Agent with Sentry on. A save replaces the text and counts up the version; Sentry splits each version into rules about who may do what, which `get` lists under the text. Empty text means no company rules. Before any save the version is 0.
export interface CompanyPolicyService {
  get(): Promise<CompanyPolicy>;
  save(input: CompanyPolicySaveInput): Promise<CompanyPolicy>;
}

// UNIT_BOUNDARY_DESCRIPTION: the company rules an Agent's tool access shows beside its own rules, read-only: the only way to change them is the company security policy's text.
export interface CompanyRulesReader {
  forAgent(input: CompanyRulesForAgentInput): Promise<CompanyRulesForAgent>;
}
