import type { Db } from "db";
import { createAgentPolicyRepository } from "./infrastructure/agent-policy-repository.js";
import {
  agentPolicyOf,
  createAgentPolicyForUser,
  createAgentPolicyRulesWriter,
  type PolicyTarget,
} from "./services/agent-policy-service.js";

// UNIT_BOUNDARY_DESCRIPTION: the policies of Agents, wired for the api-server: a person's read and the owner's save, Sentry's read and its write of the rules split from a version, every Agent's rules as the tool-access policy's data reads them, and the clean-up of a deleted Agent's policy.
export function composeAgentPolicyModule(deps: {
  db: Db;
  changed: () => Promise<void> | void;
  targetsOf: (agentId: string) => Promise<readonly PolicyTarget[] | null>;
}) {
  const repo = createAgentPolicyRepository(deps.db);
  return {
    forUser: createAgentPolicyForUser({ repo }),
    read: (agentId: string) => agentPolicyOf(repo, agentId),
    rules: createAgentPolicyRulesWriter({
      repo,
      changed: deps.changed,
      targetsOf: deps.targetsOf,
    }),
    readAllRules: () => repo.readAllRules(),
    cleanupSource: {
      name: "agent-policies",
      listAgentIds: () => repo.listAgentIds(),
      cleanup: async (agentId: string) => {
        await repo.deleteFor(agentId);
        await deps.changed();
      },
    },
  };
}

export type AgentPolicyModule = ReturnType<typeof composeAgentPolicyModule>;
