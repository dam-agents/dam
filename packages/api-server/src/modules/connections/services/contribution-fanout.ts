import type { Connection, Contribution } from "api-server-api";
import {
  connectionCredentialChangedEvent,
  type RuntimeMutator,
} from "../../runtime-delivery/index.js";

export interface FanOutPort {
  setConnectionGrants(agentId: string, connectionIds: string[]): Promise<void>;
  syncEgressHosts(input: {
    agentId: string;
    decidedBy: string;
    grants: Map<
      string,
      { hosts: { host: string; port?: number; pathPattern?: string }[] }
    >;
    ownedSourceIds: ReadonlySet<string>;
  }): Promise<void>;
}

export interface ContributionFanOutInput {
  agentId: string;
  ownerId: string;
  grantedConnections: Connection[];
  allOwnerConnectionIds: ReadonlySet<string>;
}

export interface ContributionFanOut {
  apply(input: ContributionFanOutInput): Promise<void>;
  project(input: ContributionFanOutInput): Promise<void>;
  publish(agentId: string): Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: tells one Agent that a Connection it holds got a new credential, so its model catalog lists that provider again; nothing of the credential travels. */
  relist(agentId: string, connectionId: string): Promise<void>;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the push behind `relist`, for a caller that
 * holds the Agents of a Connection without a fan-out of its own (an OAuth
 * re-authorization): each Agent gets one event on its next state apply.
 */
export async function relistConnection(
  runtimeMutator: RuntimeMutator,
  agentIds: readonly string[],
  connectionId: string,
): Promise<void> {
  for (const agentId of agentIds) {
    await runtimeMutator.bump(agentId, [
      connectionCredentialChangedEvent(agentId, connectionId, new Date()),
    ]);
    await runtimeMutator.enqueueAfterCommit(agentId);
  }
}

export function createContributionFanOut(deps: {
  port: FanOutPort;
  runtimeMutator: RuntimeMutator;
}): ContributionFanOut {
  async function project({
    agentId,
    ownerId,
    grantedConnections,
    allOwnerConnectionIds,
  }: ContributionFanOutInput): Promise<void> {
    await deps.port.setConnectionGrants(
      agentId,
      grantedConnections.map((c) => c.id),
    );
    const egressGrants = new Map<
      string,
      { hosts: { host: string; port?: number; pathPattern?: string }[] }
    >();
    for (const conn of grantedConnections) {
      const hosts = conn.contributions
        .filter(
          (
            c,
          ): c is Extract<
            Contribution,
            { kind: "egress-allow" | "egress-inject" | "egress-sign" }
          > =>
            c.kind === "egress-allow" ||
            c.kind === "egress-inject" ||
            c.kind === "egress-sign",
        )
        .map((c) => ({
          host: c.host,
          ...(c.port ? { port: c.port } : {}),
          ...(c.pathPattern ? { pathPattern: c.pathPattern } : {}),
        }));
      if (hosts.length > 0) {
        egressGrants.set(conn.id, { hosts });
      }
    }
    await deps.port.syncEgressHosts({
      agentId,
      decidedBy: ownerId,
      grants: egressGrants,
      ownedSourceIds: allOwnerConnectionIds,
    });
  }

  async function publish(agentId: string): Promise<void> {
    await deps.runtimeMutator.bump(agentId, []);
    await deps.runtimeMutator.enqueueAfterCommit(agentId);
  }

  return {
    project,
    publish,
    async relist(agentId: string, connectionId: string): Promise<void> {
      await relistConnection(deps.runtimeMutator, [agentId], connectionId);
    },
    async apply(input) {
      await project(input);
      await publish(input.agentId);
    },
  };
}
