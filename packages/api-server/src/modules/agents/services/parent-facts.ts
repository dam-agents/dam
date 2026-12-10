import type { AgentsRepository } from "../infrastructure/agents-repository.js";
import type { AgentEditorsRepository } from "../infrastructure/agent-editors-repository.js";
import type { AgentParentsRepository } from "../infrastructure/agent-parents-repository.js";
import {
  agentResource,
  type AgentSharing,
  type ParentFacts,
} from "../domain/agent-resource.js";

/* UNIT_BOUNDARY_DESCRIPTION: which of some Agents act as their owner on this install, read from their grants of the platform Connection as stored now. */
export type ActingAsOwner = (
  agentIds: readonly string[],
) => Promise<ReadonlySet<string>>;

/* UNIT_BOUNDARY_DESCRIPTION: an Agent read only for who holds it, never for who may act on it: no editors, and no grant that would matter. */
const NOT_SHARED: AgentSharing = { editors: [], actsAsOwner: false };

/**
 * UNIT_BOUNDARY_DESCRIPTION: The parent of an Agent with what an access
 * decision needs of it: its id, the user its account belongs to, and its
 * Editor List. A sub-agent's parent is the stored one; an Environment's is
 * the Agent it belongs to, so an Environment is decided on as a sub-agent of
 * that Agent. Null for any other Agent, which its account holds. A parent
 * that is gone is still answered, with no owner, so the one builder of an
 * Agent's resource refuses it instead of a reader deciding that here. Every
 * reader of an Agent's resource takes the parent from this one function.
 */
export function parentFactsReader(deps: {
  parents: Pick<AgentParentsRepository, "parentOf">;
  repo: Pick<AgentsRepository, "get">;
  editors: Pick<AgentEditorsRepository, "list">;
  actingAsOwner: ActingAsOwner;
}): (agent: {
  id: string;
  spec: { environmentOf?: string | undefined };
}) => Promise<ParentFacts | null> {
  return async (agent) => {
    const parentId =
      (await deps.parents.parentOf(agent.id)) ??
      agent.spec.environmentOf ??
      null;
    if (parentId === null) return null;
    const parent = await deps.repo.get(parentId);
    return {
      id: parentId,
      owner: parent?.owner,
      editors: parent ? await deps.editors.list(parentId) : [],
      actsAsOwner: (await deps.actingAsOwner([parentId])).has(parentId),
    };
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The Agent a sub-agent's model calls are paid
 * as: its stored parent, by the same rule the access decision reads a parent
 * with, so a parent counts only while it exists in the sub-agent's own
 * account. Null for any other Agent. A record that names a parent in
 * another account, which no service writes, therefore never makes that
 * account's Agent pay.
 */
export function parentPayerReader(deps: {
  parents: Pick<AgentParentsRepository, "parentOf">;
  ownerOf: (agentId: string) => Promise<string | null>;
}): (agentId: string) => Promise<string | null> {
  return async (agentId) => {
    const parentId = await deps.parents.parentOf(agentId);
    if (parentId === null) return null;
    const [owner, parentOwner] = await Promise.all([
      deps.ownerOf(agentId),
      deps.ownerOf(parentId),
    ]);
    return (
      agentResource({ id: agentId, owner: owner ?? undefined }, NOT_SHARED, {
        id: parentId,
        owner: parentOwner ?? undefined,
        ...NOT_SHARED,
      })?.parent ?? null
    );
  };
}
