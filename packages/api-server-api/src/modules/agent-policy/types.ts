import type { z } from "zod";
import type {
  agentPolicyForConnectionInputSchema,
  agentPolicyForConnectionSchema,
  agentPolicyGetInputSchema,
  agentPolicyRuleInputSchema,
  agentPolicyRuleSchema,
  agentPolicySaveInputSchema,
  agentPolicySchema,
  policyRuleKindSchema,
} from "./schemas.js";

export type AgentPolicy = z.infer<typeof agentPolicySchema>;
export type AgentPolicyRule = z.infer<typeof agentPolicyRuleSchema>;
export type AgentPolicyRuleInput = z.infer<typeof agentPolicyRuleInputSchema>;
export type AgentPolicyGetInput = z.infer<typeof agentPolicyGetInputSchema>;
export type AgentPolicySaveInput = z.infer<typeof agentPolicySaveInputSchema>;
export type AgentPolicyForConnection = z.infer<
  typeof agentPolicyForConnectionSchema
>;
export type AgentPolicyForConnectionInput = z.infer<
  typeof agentPolicyForConnectionInputSchema
>;
export type PolicyRuleKind = z.infer<typeof policyRuleKindSchema>;

// UNIT_BOUNDARY_DESCRIPTION: a person's hold on the policies of the Agents they may see: `get` reads one Agent's policy and the rules Sentry split from it, and `save` replaces its text and counts up its version. Who may call each is the router's check; before any save the policy is empty at version 0.
export interface AgentPolicyService {
  get(input: AgentPolicyGetInput): Promise<AgentPolicy>;
  save(input: AgentPolicySaveInput): Promise<AgentPolicy>;
  /* UNIT_BOUNDARY_DESCRIPTION: the rules of the Agent's policy that cover it on one of its Connections, for its tool access, read-only. */
  forConnection(
    input: AgentPolicyForConnectionInput,
  ): Promise<AgentPolicyForConnection>;
}
