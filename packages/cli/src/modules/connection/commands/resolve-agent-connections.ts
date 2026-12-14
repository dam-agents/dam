import type { AgentConnections, ConnectionView } from "api-server-api";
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

export type ConnectionCommandDeps = TrpcCommandDeps & {
  createAgentService: (host: string) => AgentService;
};

export function readAgentGrants(
  trpc: TrpcClient,
  agentId: string,
): Promise<
  Result<AgentConnections["connections"], TransportError | AuthRequiredError>
> {
  return trpcCall(
    async () =>
      (await trpc.connections.getAgentConnections.query({ agentId }))
        .connections,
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

/* UNIT_BOUNDARY_DESCRIPTION: where the connections a ref is read among came from: every connection of the account, or the ones one Agent holds, when the caller may not list the account's. */
export type ConnectionsAmong =
  { kind: "account" } | { kind: "agent"; agentId: string };

/* UNIT_BOUNDARY_DESCRIPTION: whether the server refused the call itself, as it refuses an Agent's key the list of its owner's connections, and not a session that ran out or a server that did not answer. */
export function refusedByServer(
  error: TransportError | AuthRequiredError,
): boolean {
  return error.kind === "transport" && error.serverCode === "FORBIDDEN";
}

/** UNIT_BOUNDARY_DESCRIPTION: what grant and revoke need before they read the refs they were given — the host, the Agent, the tRPC client and the connections a ref may name — resolved and exited on the same way in both, so each differs only in how it reads a ref and what it sends. A ref is read among every connection of the account. A caller the server refuses that list, such as an Agent's own key, reads it among the connections one Agent holds instead: for `granting`, the parent of the sub-agent named, which is the only Agent that may grant it one; for `holder`, the Agent named. A refused caller with no such Agent to read gets the server's refusal. */
export async function resolveAgentConnections(
  deps: ConnectionCommandDeps,
  ref: string,
  server: string | undefined,
  standIn: "granting" | "holder",
): Promise<{
  host: string;
  agent: AgentView;
  trpc: TrpcClient;
  connections: readonly ConnectionView[];
  among: ConnectionsAmong;
}> {
  const host = await resolveActiveHost(deps, server);
  const agent = await resolveAgentOrExit(
    deps.createAgentService(host),
    ref,
    host,
  );
  const trpc = deps.buildTrpc(host);
  const readable = await readableConnections(
    trpc,
    host,
    standIn === "granting" ? (agent.parentId ?? null) : agent.id,
  );
  return { host, agent, trpc, ...readable };
}

/* UNIT_BOUNDARY_DESCRIPTION: the connections a ref may name for this caller: every connection of the account, or, for a caller the server refuses that list, the ones the Agent `standIn` holds. A refused caller with no such Agent exits on the server's refusal. */
export async function readableConnections(
  trpc: TrpcClient,
  host: string,
  standIn: string | null,
): Promise<{
  connections: readonly ConnectionView[];
  among: ConnectionsAmong;
}> {
  const allRes = await trpcCall(() => trpc.connections.list.query());
  if (allRes.ok)
    return { connections: allRes.value, among: { kind: "account" } };
  if (standIn === null || !refusedByServer(allRes.error))
    exitOnServiceError(allRes, host);
  const held = await readAgentGrants(trpc, standIn!);
  exitOnServiceError(held, host);
  return {
    connections: held.value.flatMap((g) =>
      g.connection ? [g.connection] : [],
    ),
    among: { kind: "agent", agentId: standIn! },
  };
}
