import type { RuntimeMutator } from "../../runtime-delivery/index.js";
import type { AgentParentsRepository } from "../infrastructure/agent-parents-repository.js";
import type { AgentsRepository } from "../infrastructure/agents-repository.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: Whether web search control holds on an Agent: its
 * own setting is on, or it is a sub-agent and its parent's is. The agents
 * service turns a sub-agent's own setting on with its parent's, so its gateway
 * sends what the egress check reads; this read does not rest on that. A
 * sub-agent it missed is held to the control anyway, and its model calls are
 * refused rather than let through unread. Every reader in the api-server asks
 * here.
 */
export function webSearchControlOf(deps: {
  agentOf: (
    agentId: string,
  ) => Promise<{ spec: { webSearchControl?: boolean } } | null>;
  parentOf: (agentId: string) => Promise<string | null>;
}): (agentId: string) => Promise<boolean> {
  const ownIsOn = async (agentId: string) =>
    (await deps.agentOf(agentId))?.spec.webSearchControl === true;
  return async (agentId) => {
    if (await ownIsOn(agentId)) return true;
    const parentId = await deps.parentOf(agentId);
    return parentId !== null && (await ownIsOn(parentId));
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: turns web search control on for every Agent it
 * holds on that does not have it on itself: a Restricted Agent made before the
 * control was part of the mark, and a sub-agent whose parent has it on, made
 * before a parent's switch reached its sub-agents or missed by that switch.
 * The gateway sends model call bodies only with the Agent's own control on, and
 * the egress check refuses every model call it cannot read, so without this
 * such an Agent could run nothing. Each change restarts that Agent's gateway
 * once, as the owner's own switch does; an Agent that fails is retried at the
 * next run, and the rest go on.
 */
export async function turnOnHeldWebSearchControl(deps: {
  repo: Pick<AgentsRepository, "list" | "updateSpec">;
  parents: Pick<AgentParentsRepository, "parentsOf">;
  runtimeMutator: Pick<RuntimeMutator, "bump" | "enqueueAfterCommit">;
}): Promise<void> {
  const agents = await deps.repo.list();
  const parentOf = await deps.parents.parentsOf(agents.map(({ id }) => id));
  const isOn = (agent: (typeof agents)[number]) =>
    agent.spec.webSearchControl === true;
  const held = new Set(
    agents
      .filter((agent) => agent.restricted === true || isOn(agent))
      .map(({ id }) => id),
  );
  const missing = agents.filter(
    (agent) =>
      !isOn(agent) &&
      (held.has(agent.id) || held.has(parentOf.get(agent.id) ?? "")),
  );
  const failed: unknown[] = [];
  for (const { id, owner } of missing) {
    try {
      await deps.repo.updateSpec(id, owner, { webSearchControl: true });
      await deps.runtimeMutator.bump(id, []);
      await deps.runtimeMutator.enqueueAfterCommit(id);
    } catch (err) {
      failed.push(err);
    }
  }
  if (failed.length > 0)
    throw new AggregateError(
      failed,
      `${failed.length} agent(s) not given web search control`,
    );
}
