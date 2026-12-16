import type { StoredAgentPolicyRules } from "../infrastructure/agent-policy-repository.js";

/* UNIT_BOUNDARY_DESCRIPTION: the agent policy rules of every Agent, in the shape `helm/policy/tool_access.rego` reads beside the company rules: `agent_policies` holds, per Agent, the rules of one version of its policy in Sentry's order, each a grant or a restrict of operations of that Agent (none for every call of it), with the realm roles it names. */
export interface AgentPoliciesData {
  readonly agent_policies: Readonly<
    Record<
      string,
      {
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
          readonly roles: readonly string[];
        }[];
      }
    >
  >;
}

export function agentPoliciesDataOf(
  stored: ReadonlyMap<string, StoredAgentPolicyRules>,
): AgentPoliciesData {
  return {
    agent_policies: Object.fromEntries(
      [...stored].map(([agentId, policy]) => [
        agentId,
        {
          version: policy.version,
          rules: policy.rules.map((rule) => ({
            id: rule.id,
            kind: rule.kind,
            text: rule.text,
            operations: rule.operations.map((o) => ({
              host: o.host,
              tool: o.tool,
              operation: o.operation,
            })),
            roles: [...rule.roles],
          })),
        },
      ]),
    ),
  };
}
