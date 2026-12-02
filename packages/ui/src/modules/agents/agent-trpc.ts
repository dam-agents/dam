import {
  createTRPCClient,
  createWSClient,
  httpBatchLink,
  type TRPCWebSocketClient,
  wsLink,
} from "@trpc/client";
import type { AppRouter } from "agent-runtime-api";

import { getAccessToken } from "../../auth.js";
import { queryClient } from "../../query-client.js";
import { useStore } from "../../store.js";
import { type AgentsData, agentsKeys } from "./api/queries.js";
import { isAccessRevokedClose } from "./lib/access-revoked.js";
import { relayBackoff } from "./lib/relay-backoff.js";

const IDLE_CLOSE_MS = 30_000;

type AgentTrpcClient = ReturnType<typeof createTRPCClient<AppRouter>>;

interface AgentRelay {
  client: AgentTrpcClient;
  wsClient: TRPCWebSocketClient;
  backoff: ReturnType<typeof relayBackoff>;
}

function isAbnormalClose(code: number | undefined): boolean {
  return code !== undefined && code !== 1000 && code !== 1005;
}

async function agentTrpcUrl(agentId: string): Promise<string> {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const token = await getAccessToken();
  return (
    `${proto}://${location.host}/api/agents/${encodeURIComponent(agentId)}` +
    `/trpc-ws?token=${encodeURIComponent(token)}`
  );
}

function createAgentTrpc(agentId: string): AgentRelay {
  const backoff = relayBackoff();
  const wsClient = createWSClient({
    url: () => agentTrpcUrl(agentId),
    lazy: { enabled: true, closeMs: IDLE_CLOSE_MS },
    keepAlive: { enabled: true, pongTimeoutMs: 5_000 },
    retryDelayMs: backoff.retryDelayMs,
    onOpen: () => {
      backoff.onOpen();
      useStore.getState().clearAgentUnreachable(agentId);
    },
    onError: () => useStore.getState().markAgentUnreachable(agentId),
    onClose: (cause) => {
      backoff.onClose();
      if (isAccessRevokedClose(cause?.code)) {
        forgetAgentRelay(agentId, wsClient);
        queueMicrotask(() => void wsClient.close());
        return;
      }
      if (
        isAbnormalClose(cause?.code) &&
        relays.get(agentId)?.wsClient === wsClient
      )
        useStore.getState().markAgentUnreachable(agentId);
    },
  });
  const client = createTRPCClient<AppRouter>({
    links: [wsLink({ client: wsClient })],
  });
  return { client, wsClient, backoff };
}

function forgetAgentRelay(
  agentId: string,
  wsClient: TRPCWebSocketClient,
): void {
  if (relays.get(agentId)?.wsClient === wsClient) relays.delete(agentId);
}

/* UNIT_BOUNDARY_DESCRIPTION: an agent whose relay backs off while the agent is
 * unreachable reconnects as soon as the browser learns it runs. The
 * @trpc/client in use has no way to cut a pending retry delay: a closed socket
 * is retried after `retryDelayMs`, and every request waits on that sleep. So
 * the relay is closed and dropped here, and the next request builds a client
 * with a fresh backoff that connects at once. The agents list is where the
 * browser learns the agent runs, and it learns it before it renders, so a
 * watch opened in the same update already finds the new relay. */
function reconnectAgentTrpc(agentId: string): void {
  const relay = relays.get(agentId);
  if (!relay?.backoff.inBackoff()) return;
  relays.delete(agentId);
  void relay.wsClient.close();
}

let watchingWakes = false;

function watchAgentWakes(): void {
  if (watchingWakes) return;
  watchingWakes = true;
  let running: ReadonlySet<string> = new Set();
  queryClient.getQueryCache().subscribe((event) => {
    if (event.query.queryKey[0] !== agentsKeys.root[0]) return;
    const data = event.query.state.data as AgentsData | undefined;
    const next = new Set(
      [...(data?.list ?? []), ...(data?.shared ?? [])]
        .filter((agent) => agent.state === "running")
        .map((agent) => agent.id),
    );
    for (const id of next) if (!running.has(id)) reconnectAgentTrpc(id);
    running = next;
  });
}

const relays = new Map<string, AgentRelay>();
const httpClients = new Map<string, AgentTrpcClient>();

export function agentTrpcHttp(agentId: string): AgentTrpcClient {
  let client = httpClients.get(agentId);
  if (!client) {
    client = createTRPCClient<AppRouter>({
      links: [
        httpBatchLink({
          url: `/api/agents/${encodeURIComponent(agentId)}/trpc`,
          headers: async () => ({
            Authorization: `Bearer ${await getAccessToken()}`,
          }),
        }),
      ],
    });
    httpClients.set(agentId, client);
  }
  return client;
}

export function agentTrpc(agentId: string): AgentTrpcClient {
  let relay = relays.get(agentId);
  if (!relay) {
    relay = createAgentTrpc(agentId);
    relays.set(agentId, relay);
    watchAgentWakes();
  }
  return relay.client;
}
