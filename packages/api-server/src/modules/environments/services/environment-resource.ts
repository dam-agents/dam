import type { AgentResource, EnvironmentResource } from "api-server-api";

import type { EnvironmentRecord } from "../domain/environment.js";
import { effectiveAccess } from "../domain/gate.js";
import type { MembersRepository } from "../infrastructure/members-repository.js";

/* UNIT_BOUNDARY_DESCRIPTION: an Environment's resource as the access decision reads it, from its record: null when it has none. */
export type EnvironmentResourceOf = (
  record: Pick<EnvironmentRecord, "agentId" | "owningAgentId">,
) => Promise<EnvironmentResource | null>;

/**
 * UNIT_BOUNDARY_DESCRIPTION: Reads an Environment as a resource, at each
 * request, so a change to a list counts at once: the Agent it belongs to, as
 * the access decision reads any Agent, and the members of its own lists and
 * of its Agent's lists for all of its Environments, people by email and
 * Agents by id. An Environment whose Agent no longer exists is no resource.
 */
export function createEnvironmentResources(deps: {
  agentResource: (agentId: string) => Promise<AgentResource | null>;
  members: Pick<
    MembersRepository,
    "ofAgent" | "ofEnvironment" | "agentsOfAgent" | "agentsOfEnvironment"
  >;
}): EnvironmentResourceOf {
  return async (record) => {
    const agent = await deps.agentResource(record.owningAgentId);
    if (agent === null) return null;
    const { members } = deps;
    return {
      kind: "environment",
      id: record.agentId,
      agent,
      members: {
        emails: effectiveAccess(
          await members.ofAgent(record.owningAgentId),
          await members.ofEnvironment(record.agentId),
        ),
        agents: [
          ...(await members.agentsOfAgent(record.owningAgentId)),
          ...(await members.agentsOfEnvironment(record.agentId)),
        ],
      },
    };
  };
}
