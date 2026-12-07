import type { AgentTarget, ApprovalType, Scope } from "api-server-api";
import { match } from "ts-pattern";

export interface ResolvedTarget {
  agentId: string;
  needs: Scope[];
}

/* UNIT_BOUNDARY_DESCRIPTION: What a procedure's input acts on. `agentIds` is every Agent a record the input names belongs to, for the check of a caller's binding: a record that is gone names none. `one` is the Agent an Agent Editor acts on, with the scopes the records need on top of the procedure's own; it is null when a record is gone, the records span Agents, or one is the owner's alone to answer. */
export interface TargetAgents {
  agentIds: string[];
  one: ResolvedTarget | null;
}

const APPROVAL_NEEDS: Record<ApprovalType, Scope | null> = {
  acp_native: "sessions:manage",
  ext_authz: "egressRules:manage",
  egress_proposal: "egressRules:manage",
  web_search: "egressRules:manage",
  mcp_tool_call: "egressRules:manage",
  slack_post: "channels:manage",
  spend_limit: null,
};

const onAgent = (agentId: string | undefined | null): ResolvedTarget | null =>
  agentId ? { agentId, needs: [] } : null;

const found = (agentIds: readonly (string | undefined | null)[]): string[] => [
  ...new Set(agentIds.filter((id): id is string => !!id)),
];

/**
 * UNIT_BOUNDARY_DESCRIPTION: Which Agents a procedure's input acts on, for
 * the check of a caller's binding and the check of an Agent Editor. Some
 * procedures name only a schedule, an Egress Rule, an Environment, approvals
 * or an artifact, so the Agent is read from that record without any owner
 * scope. An artifact of the owner's own belongs to no Agent, so it names none.
 * For an Agent Editor, records given together must all belong to one Agent.
 * An approval also needs the scope of what it lets through: a harness tool
 * call needs `sessions:manage`; network access, a web search, a proposed rule
 * and a call of an MCP Connection's tool need `egressRules:manage`; a Slack
 * post needs `channels:manage`. A spend limit
 * question gives an editor no target, because continuing it raises the
 * owner's own spending. With no target for an editor, the procedure runs as
 * the caller, and the owner-scoped service answers as it always did.
 */
export function createAgentTargetResolver(deps: {
  schedules: { getById(id: string): Promise<{ agentId: string } | null> };
  egressRules: { getById(id: string): Promise<{ agentId: string } | null> };
  environments: {
    get(id: string): Promise<{ owningAgentId: string } | null>;
  };
  approvals: {
    getPending(
      id: string,
    ): Promise<{ agentId: string; type: ApprovalType } | null>;
  };
  artifacts: {
    getById(id: string): Promise<{ agentId: string | null } | null>;
  };
}): (target: AgentTarget) => Promise<TargetAgents> {
  const oneAgent = (agentIds: readonly (string | undefined)[]) => {
    const [agentId, ...rest] = [...new Set(agentIds)];
    return rest.length === 0 ? agentId : undefined;
  };
  const records = (
    agentIds: readonly (string | undefined)[],
  ): TargetAgents => ({
    agentIds: found(agentIds),
    one: onAgent(oneAgent(agentIds)),
  });
  return (target) =>
    match(target)
      .with({ kind: "agent" }, ({ agentId }) =>
        Promise.resolve(records([agentId])),
      )
      .with({ kind: "schedules" }, async ({ scheduleIds }) =>
        records(
          await Promise.all(
            scheduleIds.map(
              async (id) => (await deps.schedules.getById(id))?.agentId,
            ),
          ),
        ),
      )
      .with({ kind: "egressRule" }, async ({ ruleId }) =>
        records([(await deps.egressRules.getById(ruleId))?.agentId]),
      )
      .with({ kind: "environment" }, async ({ environmentId }) =>
        records([(await deps.environments.get(environmentId))?.owningAgentId]),
      )
      .with({ kind: "artifact" }, async ({ artifactId }) =>
        records([
          (await deps.artifacts.getById(artifactId))?.agentId ?? undefined,
        ]),
      )
      .with({ kind: "approvals" }, async ({ approvalIds }) => {
        const rows = await Promise.all(
          approvalIds.map((id) => deps.approvals.getPending(id)),
        );
        const agentIds = found(rows.map((row) => row?.agentId));
        const agentId = oneAgent(rows.map((row) => row?.agentId));
        const needs = rows.map((row) => row && APPROVAL_NEEDS[row.type]);
        if (!agentId || needs.some((need) => !need))
          return { agentIds, one: null };
        return {
          agentIds,
          one: { agentId, needs: [...new Set(needs as Scope[])] },
        };
      })
      .exhaustive();
}
