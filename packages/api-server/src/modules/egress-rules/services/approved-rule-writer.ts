import { randomUUID } from "node:crypto";
import type {
  EgressRulesRepository,
  NewEgressRule,
} from "../infrastructure/egress-rules-repository.js";
import type { EgressRuleRow } from "../domain/types.js";
import type { AgentL7HostsPort } from "../infrastructure/k8s-agent-l7-hosts-port.js";
import {
  type EgressRuleWriteOutcome,
  type RuleWriterRepository,
  writeRule,
} from "./egress-rule-writer.js";
import { reconvergeAgentL7Hosts } from "./l7-promotion-reconcile.js";

class RuleClash extends Error {
  constructor(
    readonly agentId: string,
    readonly existing: EgressRuleRow,
  ) {
    super("an Agent holds the opposite rule");
  }
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: writes one rule for several Agents in one
 * transaction: a sub-agent's request the owner allowed for its parent too. An
 * Agent that holds the opposite rule rolls all of it back, so neither is ever
 * opened without the other.
 */
export function createApprovedRuleWriter(deps: {
  repo: Pick<EgressRulesRepository, "listForAgent">;
  inTransaction: <T>(
    write: (repo: RuleWriterRepository) => Promise<T>,
  ) => Promise<T>;
  l7Hosts: AgentL7HostsPort;
}) {
  return {
    async insertForEach(
      agentIds: readonly string[],
      rule: Omit<NewEgressRule, "id" | "agentId">,
    ) {
      try {
        const rules = await deps.inTransaction(async (repo) => {
          const written: Exclude<
            EgressRuleWriteOutcome,
            { kind: "verdict-clash" }
          >[] = [];
          for (const agentId of agentIds) {
            const outcome = await writeRule(repo, {
              ...rule,
              id: randomUUID(),
              agentId,
            });
            if (outcome.kind === "verdict-clash")
              throw new RuleClash(agentId, outcome.existing);
            written.push(outcome);
          }
          return written;
        });
        for (const agentId of agentIds)
          await reconvergeAgentL7Hosts(deps, agentId);
        return { kind: "written" as const, rules };
      } catch (err) {
        if (!(err instanceof RuleClash)) throw err;
        const { agentId, existing } = err;
        return { kind: "verdict-clash" as const, agentId, existing };
      }
    },
  };
}
