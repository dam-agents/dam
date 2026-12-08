import { z } from "zod";
import {
  companyRulesForAgentInputSchema,
  companyRulesForAgentSchema,
  COMPANY_RULE_MAX_CHARS,
  COMPANY_RULE_MAX_ITEMS,
  COMPANY_RULES_MAX,
  companyRuleOperationSchema,
  policyRuleKindSchema,
} from "../company-policy/schemas.js";

export { policyRuleKindSchema };

export const AGENT_POLICY_MAX_CHARS = 8000;
const NAME_MAX = 256;

/* UNIT_BOUNDARY_DESCRIPTION: a rule Sentry split from an Agent's policy, as it is written: the policy's clause, verbatim, whether it grants or restricts, the operations it covers (empty for every call of the Agent), and the realm roles it names. An agent policy names no other Agent, so a rule has no Agents of its own. */
export const agentPolicyRuleInputSchema = z.strictObject({
  text: z.string().trim().min(1).max(COMPANY_RULE_MAX_CHARS),
  kind: policyRuleKindSchema,
  operations: z.array(companyRuleOperationSchema).max(COMPANY_RULE_MAX_ITEMS),
  roles: z
    .array(z.string().min(1).max(NAME_MAX))
    .min(1)
    .max(COMPANY_RULE_MAX_ITEMS),
});

export const agentPolicyRulesWriteSchema = z.strictObject({
  version: z.number().int().positive(),
  rules: z.array(agentPolicyRuleInputSchema).max(COMPANY_RULES_MAX),
});

export const agentPolicyRuleSchema = z.object({
  text: z.string(),
  kind: policyRuleKindSchema,
  operations: z.array(companyRuleOperationSchema),
  roles: z.array(z.string()),
});

export const agentPolicySchema = z.object({
  agentId: z.string(),
  text: z.string(),
  version: z.number().int().nonnegative(),
  updatedAt: z.string().nullable(),
  updatedByEmail: z.string().nullable(),
  /* UNIT_BOUNDARY_DESCRIPTION: the version of the Agent's policy its rules were split from, or null before any split; lower than `version` while the latest save is being split, when the earlier version's rules still decide. */
  rulesVersion: z.number().int().nullable(),
  rules: z.array(agentPolicyRuleSchema),
});

export const agentPolicyGetInputSchema = z.object({
  agentId: z.string().min(1),
});

export const agentPolicySaveInputSchema = z.object({
  agentId: z.string().min(1),
  text: z
    .string()
    .trim()
    .max(
      AGENT_POLICY_MAX_CHARS,
      `the policy is at most ${AGENT_POLICY_MAX_CHARS} characters`,
    ),
});

export const agentPolicyForConnectionInputSchema =
  companyRulesForAgentInputSchema;

/* UNIT_BOUNDARY_DESCRIPTION: the rules of an Agent's own policy that decide its calls on one of its MCP Connections, read-only, in the shape of the company rules an Agent's tool access shows: the policy version they come from, the rules of every call of the Agent, and the rules of a tool (operation null) or of one operation of it on the Connection's MCP server, each with its kind. Empty for an Agent with Sentry off, which its policy does not decide. */
export const agentPolicyForConnectionSchema = companyRulesForAgentSchema;
