import {
  PLATFORM_ENVIRONMENTS_SOURCE,
  type EgressRuleSource,
} from "api-server-api";
import type {
  EgressRulesRepository,
  NewEgressRule,
} from "../infrastructure/egress-rules-repository.js";
import type { EgressRuleRow } from "../domain/types.js";
import type { AgentL7HostsPort } from "../infrastructure/k8s-agent-l7-hosts-port.js";
import { reconvergeAgentL7Hosts } from "./l7-promotion-reconcile.js";

export type EgressRuleWriteOutcome =
  | { kind: "inserted"; row: EgressRuleRow }
  | {
      kind: "duplicate";
      row: EgressRuleRow;
      tookOwnershipFrom?: EgressRuleSource;
    }
  | { kind: "verdict-clash"; existing: EgressRuleRow };

export interface EgressRuleWriter {
  insert(input: NewEgressRule): Promise<EgressRuleWriteOutcome>;
}

export type RuleWriterRepository = Pick<
  EgressRulesRepository,
  "insert" | "updateTakeOwnership"
>;

// UNIT_BOUNDARY_DESCRIPTION: a person's rule that repeats one the platform or a preset wrote takes that row over, except the platform's Environments rule: its row is what tells the platform its owner removed it, so it stays the platform's, and the person's rule is that row.
export async function writeRule(
  repo: RuleWriterRepository,
  input: NewEgressRule,
): Promise<EgressRuleWriteOutcome> {
  const row = await repo.insert(input);
  if (row.verdict !== input.verdict)
    return { kind: "verdict-clash", existing: row };
  if (row.id === input.id) return { kind: "inserted", row };
  if (
    row.source === "manual" ||
    row.source === "inbox" ||
    row.source === PLATFORM_ENVIRONMENTS_SOURCE ||
    (input.source !== "manual" && input.source !== "inbox")
  )
    return { kind: "duplicate", row };
  const promoted = await repo.updateTakeOwnership({
    id: row.id,
    method: row.method,
    pathPattern: row.pathPattern,
    verdict: row.verdict,
    decidedBy: input.decidedBy,
    source: input.source,
  });
  return promoted
    ? { kind: "duplicate", row: promoted, tookOwnershipFrom: row.source }
    : { kind: "duplicate", row };
}

export function createEgressRuleWriter(deps: {
  repo: EgressRulesRepository;
  l7Hosts: AgentL7HostsPort;
}): EgressRuleWriter {
  return {
    async insert(input) {
      const outcome = await writeRule(deps.repo, input);
      if (outcome.kind !== "verdict-clash")
        await reconvergeAgentL7Hosts(deps, input.agentId);
      return outcome;
    },
  };
}
