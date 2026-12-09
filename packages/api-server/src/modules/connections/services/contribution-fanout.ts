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
    keepOut?: GiftKeepOut;
  }): Promise<void>;
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a host of a Connection stays out of the Agent that is given it, because the giver does not reach all of that host. */
export type GiftKeepOut = (
  connectionId: string,
  allow: { host: string; port?: number; method: string; pathPattern: string },
) => boolean;

export interface ContributionFanOutInput {
  agentId: string;
  ownerId: string;
  grantedConnections: Connection[];
  allOwnerConnectionIds: ReadonlySet<string>;
  /* UNIT_BOUNDARY_DESCRIPTION: set when the grants being written are bounded by what an Agent holds: the new rules are recorded as the giver's, and each host the giver does not reach is kept out. */
  gift?: { by: string; keepOut: GiftKeepOut };
}

export interface ContributionFanOut {
  apply(input: ContributionFanOutInput): Promise<void>;
  project(input: ContributionFanOutInput): Promise<void>;
  publish(agentId: string): Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: tells one Agent that a Connection it holds got a new credential, so its model catalog lists that provider again; nothing of the credential travels. */
  relist(agentId: string, connectionId: string): Promise<void>;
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
    gift,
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
      decidedBy: gift?.by ?? ownerId,
      grants: egressGrants,
      ownedSourceIds: allOwnerConnectionIds,
      ...(gift ? { keepOut: gift.keepOut } : {}),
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
      await deps.runtimeMutator.bump(agentId, [
        connectionCredentialChangedEvent(agentId, connectionId, new Date()),
      ]);
      await deps.runtimeMutator.enqueueAfterCommit(agentId);
    },
    async apply(input) {
      await project(input);
      await publish(input.agentId);
    },
  };
}
