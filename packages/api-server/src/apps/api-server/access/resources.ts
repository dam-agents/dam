import {
  accountOfUser,
  type AgentRef,
  type AgentResource,
  type Resource,
} from "api-server-api";
import { match } from "ts-pattern";

/* UNIT_BOUNDARY_DESCRIPTION: the stored records a call can name an Agent through, each read by its id alone, whoever's it is. Each answers which Agent the record belongs to, and an artifact also whose account it is in, since an artifact of the owner's own belongs to no Agent. */
export interface RecordOwners {
  agent: (agentId: string) => Promise<AgentResource | null>;
  schedule: (id: string) => Promise<{ agentId: string } | null>;
  egressRule: (id: string) => Promise<{ agentId: string } | null>;
  environment: (id: string) => Promise<{ owningAgentId: string } | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: every Agent an answer to the approval is about: the one that asked, and the parent it names when the owner answers for both. */
  approval: (id: string) => Promise<{ agentIds: readonly string[] } | null>;
  artifact: (
    id: string,
  ) => Promise<{ owner: string; agentId: string | null } | null>;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The resources a call acts on, read from the
 * records it names, never from the rest of its input: an Agent, or an
 * account for an artifact of the owner's own. Null when any record named
 * does not exist, or a call names none, so a call is never decided on fewer
 * records than it names.
 */
export function createResourceResolver(
  owners: RecordOwners,
): (ref: AgentRef) => Promise<readonly Resource[] | null> {
  const agentsOf = async (
    agentIds: readonly (string | null)[],
  ): Promise<readonly Resource[] | null> => {
    if (agentIds.length === 0 || agentIds.includes(null)) return null;
    const nodes = await Promise.all(
      [...new Set(agentIds as string[])].map(owners.agent),
    );
    return nodes.includes(null) ? null : (nodes as AgentResource[]);
  };
  const each = async <T>(
    ids: readonly string[],
    read: (id: string) => Promise<T | null>,
    agentOf: (record: T) => string | readonly string[],
  ): Promise<readonly (string | null)[]> =>
    (
      await Promise.all(
        ids.map(async (id) => {
          const record = await read(id);
          return record === null ? null : agentOf(record);
        }),
      )
    ).flat();

  return (ref) =>
    match(ref)
      .with({ kind: "agent" }, ({ agentId }) => agentsOf([agentId]))
      .with({ kind: "schedules" }, async ({ scheduleIds }) =>
        agentsOf(await each(scheduleIds, owners.schedule, (s) => s.agentId)),
      )
      .with({ kind: "egressRule" }, async ({ ruleId }) =>
        agentsOf(await each([ruleId], owners.egressRule, (r) => r.agentId)),
      )
      .with({ kind: "environment" }, async ({ environmentId }) =>
        agentsOf(
          await each(
            [environmentId],
            owners.environment,
            (e) => e.owningAgentId,
          ),
        ),
      )
      .with({ kind: "approvals" }, async ({ approvalIds }) =>
        agentsOf(await each(approvalIds, owners.approval, (a) => a.agentIds)),
      )
      .with({ kind: "artifact" }, async ({ artifactId }) => {
        const artifact = await owners.artifact(artifactId);
        if (artifact === null) return null;
        if (artifact.agentId !== null) return agentsOf([artifact.agentId]);
        return [
          {
            kind: "account" as const,
            id: accountOfUser(artifact.owner),
            owner: artifact.owner,
          },
        ];
      })
      .exhaustive();
}
