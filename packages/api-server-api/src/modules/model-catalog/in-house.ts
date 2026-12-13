import { CURVE_BENDER_DEPLOYMENT_TEMPLATE_ID } from "../connections/providers.js";

const IN_HOUSE_BY_MODEL: ReadonlySet<string> = new Set([
  "ibm-litellm",
  "curve-bender",
]);

const IN_HOUSE_WHOLE: ReadonlySet<string> = new Set([
  CURVE_BENDER_DEPLOYMENT_TEMPLATE_ID,
]);

/**
 * UNIT_BOUNDARY_DESCRIPTION: which provider templates can serve an In-house
 * Model, the only models a Restricted Agent runs. IBM LiteLLM and Curve
 * Bender are judged model by model, from their model info: a model is
 * in-house when that info names a vLLM upstream for it. The shared
 * CurveBender is in-house as a whole, because its shared key cannot read
 * model info. Every other template (Anthropic, OpenAI, Bedrock, Bob) serves
 * no In-house Model.
 */
export const inHouseModels = {
  servedBy(templateId: string): boolean {
    return IN_HOUSE_BY_MODEL.has(templateId) || IN_HOUSE_WHOLE.has(templateId);
  },
  wholeProvider(templateId: string): boolean {
    return IN_HOUSE_WHOLE.has(templateId);
  },
  includes(templateId: string, vllmUpstream: boolean | undefined): boolean {
    return (
      IN_HOUSE_WHOLE.has(templateId) ||
      (IN_HOUSE_BY_MODEL.has(templateId) && vllmUpstream === true)
    );
  },
} as const;
