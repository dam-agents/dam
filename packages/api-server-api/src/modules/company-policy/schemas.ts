import { z } from "zod";

export const COMPANY_POLICY_MAX_CHARS = 8000;
export const COMPANY_RULES_MAX = 200;
export const COMPANY_RULE_MAX_CHARS = 1000;
export const COMPANY_RULE_MAX_ITEMS = 100;
const NAME_MAX = 256;

/* UNIT_BOUNDARY_DESCRIPTION: whether a policy rule grants an operation to the people who hold one of its roles ("may"), or restricts it to them ("only"). */
export const policyRuleKindSchema = z.enum(["grant", "restrict"]);

/* UNIT_BOUNDARY_DESCRIPTION: one operation a company rule covers: a tool of the MCP server at `host`, and one operation of it, or null for every operation of the tool. */
export const companyRuleOperationSchema = z.strictObject({
  host: z.string().min(1).max(NAME_MAX),
  tool: z.string().min(1).max(NAME_MAX),
  operation: z.string().min(1).max(NAME_MAX).nullable(),
});

/* UNIT_BOUNDARY_DESCRIPTION: a rule Sentry split from the company security policy, as it is written: the policy's sentence, whether it grants its operations to the people who hold one of its roles or restricts them to those people, the operations and the Agents (by id) it covers, either empty for every one, and the realm roles it names. */
export const companyRuleInputSchema = z.strictObject({
  text: z.string().trim().min(1).max(COMPANY_RULE_MAX_CHARS),
  kind: policyRuleKindSchema,
  operations: z.array(companyRuleOperationSchema).max(COMPANY_RULE_MAX_ITEMS),
  agents: z.array(z.string().min(1).max(NAME_MAX)).max(COMPANY_RULE_MAX_ITEMS),
  roles: z
    .array(z.string().min(1).max(NAME_MAX))
    .min(1)
    .max(COMPANY_RULE_MAX_ITEMS),
});

export const companyRulesWriteSchema = z.strictObject({
  version: z.number().int().positive(),
  rules: z.array(companyRuleInputSchema).max(COMPANY_RULES_MAX),
});

export const companyRuleSchema = z.object({
  text: z.string(),
  kind: policyRuleKindSchema,
  operations: z.array(companyRuleOperationSchema),
  agents: z.array(z.object({ id: z.string(), name: z.string().nullable() })),
  roles: z.array(z.string()),
});

export const companyPolicySchema = z.object({
  text: z.string(),
  version: z.number().int().nonnegative(),
  updatedAt: z.string().nullable(),
  updatedByEmail: z.string().nullable(),
  /* UNIT_BOUNDARY_DESCRIPTION: the version of the policy the rules were split from, or null before any split; lower than `version` while the latest save is being split, when the earlier version's rules still decide. */
  rulesVersion: z.number().int().nullable(),
  rules: z.array(companyRuleSchema),
});

export const companyPolicySaveInputSchema = z.object({
  text: z
    .string()
    .trim()
    .max(
      COMPANY_POLICY_MAX_CHARS,
      `the policy is at most ${COMPANY_POLICY_MAX_CHARS} characters`,
    ),
});

export const companyRulesForAgentInputSchema = z.object({
  agentId: z.string().min(1),
  connectionId: z.string().min(1),
});

/* UNIT_BOUNDARY_DESCRIPTION: a company rule as an Agent's tool access shows it: the policy's sentence, whether it grants or restricts, and the roles it names. */
export const coveringCompanyRuleSchema = z.object({
  text: z.string(),
  kind: policyRuleKindSchema,
  roles: z.array(z.string()),
});

/* UNIT_BOUNDARY_DESCRIPTION: the company rules that decide an Agent's calls on one of its MCP Connections, read-only: the policy version they come from, the rules that cover every call of the Agent, and the rules of a tool (operation null) or of one operation of it on the Connection's MCP server. Empty for an Agent with Sentry off, which the company rules do not decide. */
export const companyRulesForAgentSchema = z.object({
  version: z.number().int().nullable(),
  agentWide: z.array(coveringCompanyRuleSchema),
  tools: z.array(
    coveringCompanyRuleSchema.extend({
      tool: z.string(),
      operation: z.string().nullable(),
    }),
  ),
});
