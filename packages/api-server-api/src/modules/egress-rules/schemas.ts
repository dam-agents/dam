import { z } from "zod";
import { wildcardHostNarrowingError } from "./types.js";

export const ruleVerdictSchema = z.enum(["allow", "deny"]);

export const EGRESS_HOST =
  /^(?:\*|(?:\*\.)?[a-zA-Z0-9](?:[-a-zA-Z0-9]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[-a-zA-Z0-9]{0,61}[a-zA-Z0-9])?)*)$/;
export const egressHostSchema = z
  .string()
  .min(1)
  .max(253)
  .regex(EGRESS_HOST, "host must be a DNS hostname, a *.wildcard, or bare *");

export const egressPresetSchema = z.enum(["none", "trusted", "all"]);

export const egressRuleListForAgentInputSchema = z.object({
  agentId: z.string().min(1),
});

export const egressRuleCurrentPresetInputSchema = z.object({
  agentId: z.string().min(1),
});

const egressRuleFields = {
  host: egressHostSchema,
  port: z.number().int().min(1).max(65535).optional(),
  method: z.string().min(1).default("*"),
  pathPattern: z.string().min(1).default("*"),
  verdict: ruleVerdictSchema,
};

export const egressRuleFieldsSchema = z.object(egressRuleFields);

export const refuseNarrowedWildcardHost = (
  rule: { host: string; method?: string; pathPattern?: string },
  ctx: z.RefinementCtx,
): void => {
  const message = wildcardHostNarrowingError({
    host: rule.host,
    method: rule.method ?? "*",
    pathPattern: rule.pathPattern ?? "*",
  });
  if (message) ctx.addIssue({ code: "custom", message, path: ["host"] });
};

export const egressRuleCreateInputSchema = z
  .object({ agentId: z.string().min(1), ...egressRuleFields })
  .superRefine(refuseNarrowedWildcardHost);

export const egressRuleUpdateInputSchema = z.object({
  id: z.string().min(1),
  method: z.string().min(1).optional(),
  pathPattern: z.string().min(1).optional(),
  verdict: ruleVerdictSchema.optional(),
});

export const egressRuleGetInputSchema = z.object({
  id: z.string().min(1),
});

export const egressRuleRevokeInputSchema = z.object({
  id: z.string().min(1),
});

export const egressPlatformRuleInputSchema = z.object({
  agentId: z.string().min(1),
});

export const egressRuleApplyPresetInputSchema = z.object({
  agentId: z.string().min(1),
  preset: egressPresetSchema,
});

export const egressChildEgressInputSchema = z.object({
  agentId: z.string().min(1),
});

/* UNIT_BOUNDARY_DESCRIPTION: a copy of a parent's network rules for one host onto its sub-agent: the sub-agent, and the host its parent names. A wildcard host passes the form and is refused with the reason. */
export const egressGiveInputSchema = z.strictObject({
  agentId: z.string().min(1),
  host: egressHostSchema,
});

export const egressSetChildEgressInputSchema = z.object({
  agentId: z.string().min(1),
  on: z.boolean(),
});
