import type { StoredCompanyRules } from "../infrastructure/company-policy-repository.js";

/* UNIT_BOUNDARY_DESCRIPTION: the company rules and the Agents they decide, in the shape `helm/policy/tool_access.rego` reads beside the tool rules: `company` holds the rules of one policy version in Sentry's order, each a grant or a restrict, and `sentry_agents` every Agent with Sentry on, the only Agents a company rule decides. */
export interface CompanyRulesData {
  readonly company: {
    readonly version: number | null;
    readonly rules: readonly {
      readonly id: string;
      readonly kind: "grant" | "restrict";
      readonly text: string;
      readonly operations: readonly {
        readonly host: string;
        readonly tool: string;
        readonly operation: string | null;
      }[];
      readonly agents: readonly string[];
      readonly roles: readonly string[];
    }[];
  };
  readonly sentry_agents: Readonly<Record<string, true>>;
}

export function companyRulesDataOf(
  stored: StoredCompanyRules,
  sentryAgents: readonly string[],
): CompanyRulesData {
  return {
    company: {
      version: stored.version,
      rules: stored.rules.map((rule) => ({
        id: rule.id,
        kind: rule.kind,
        text: rule.text,
        operations: rule.operations.map((o) => ({
          host: o.host,
          tool: o.tool,
          operation: o.operation,
        })),
        agents: [...rule.agents],
        roles: [...rule.roles],
      })),
    },
    sentry_agents: Object.fromEntries(
      sentryAgents.map((id) => [id, true] as const),
    ),
  };
}
