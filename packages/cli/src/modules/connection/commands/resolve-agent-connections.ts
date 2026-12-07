import type { ConnectionView } from "api-server-api";
import type { Result } from "../../../result.js";
import type { AgentService } from "../../agent/index.js";
import { resolveAgentOrExit } from "../../agent/commands/errors.js";
import type { AgentView } from "../../agent/domain/agent-view.js";
import type { AuthRequiredError, TransportError } from "../../shared/errors.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";
import type { AgentGrant } from "../domain/default-account.js";

export type ConnectionCommandDeps = TrpcCommandDeps & {
  createAgentService: (host: string) => AgentService;
};

export function readAgentGrants(
  trpc: TrpcClient,
  agentId: string,
): Promise<Result<readonly AgentGrant[], TransportError | AuthRequiredError>> {
  return trpcCall(async () =>
    (
      await trpc.connections.getAgentConnections.query({ agentId })
    ).connections.map(
      ({ connectionId, grantedAt, preferred, toolAccess, scope }) => ({
        connectionId,
        grantedAt,
        preferred,
        ...(toolAccess && { toolAccess }),
        ...(scope && { scope }),
      }),
    ),
  );
}

export function readAgentConnectionIds(
  trpc: TrpcClient,
  agentId: string,
): Promise<Result<readonly string[], TransportError | AuthRequiredError>> {
  return trpcCall(async () =>
    (
      await trpc.connections.getAgentConnections.query({ agentId })
    ).connections.map((c) => c.connectionId),
  );
}

/** UNIT_BOUNDARY_DESCRIPTION: what grant and revoke need before they read the refs they were given — the host, the Agent, the tRPC client and every connection on the instance — resolved and exited on the same way in both, so each differs only in how it reads a ref and what it sends. */
export async function resolveAgentConnections(
  deps: ConnectionCommandDeps,
  ref: string,
  server: string | undefined,
): Promise<{
  host: string;
  agent: AgentView;
  trpc: TrpcClient;
  connections: readonly ConnectionView[];
}> {
  const host = await resolveActiveHost(deps, server);
  const agent = await resolveAgentOrExit(
    deps.createAgentService(host),
    ref,
    host,
  );
  const trpc = deps.buildTrpc(host);
  const allRes = await trpcCall(() => trpc.connections.list.query());
  exitOnServiceError(allRes, host);
  return { host, agent, trpc, connections: allRes.value };
}
