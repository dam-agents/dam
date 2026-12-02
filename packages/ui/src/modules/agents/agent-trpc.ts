import {
  createTRPCClient,
  createWSClient,
  httpBatchLink,
  wsLink,
} from "@trpc/client";
import type { AppRouter } from "agent-runtime-api";

import { getAccessToken } from "../../auth.js";
import { useStore } from "../../store.js";
import type { AgentState } from "../../types.js";
import { cachedAgent } from "./api/queries.js";
import { isAccessRevokedClose } from "./lib/access-revoked.js";
import { relayBackoff } from "./lib/relay-backoff.js";

const IDLE_CLOSE_MS = 30_000;

/* UNIT_BOUNDARY_DESCRIPTION: the states in which the browser shows an Agent
 * coming up, as `useOperableState` reads them. The relay is retried quickly
 * only in these, so an Agent that is down for any other reason keeps the slow
 * backoff that #4219 added. */
const AGENT_COMING_UP: ReadonlySet<AgentState> = new Set([
  "starting",
  "preparing_workspace",
]);

type AgentTrpcClient = ReturnType<typeof createTRPCClient<AppRouter>>;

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

function createAgentTrpc(agentId: string): AgentTrpcClient {
  const waking = () => {
    const state = cachedAgent(agentId)?.state;
    return state !== undefined && AGENT_COMING_UP.has(state);
  };
  const backoff = relayBackoff({ waking });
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
        forgetAgentTrpc(agentId, client);
        queueMicrotask(() => void wsClient.close());
        return;
      }
      if (isAbnormalClose(cause?.code))
        useStore.getState().markAgentUnreachable(agentId);
    },
  });
  const client = createTRPCClient<AppRouter>({
    links: [wsLink({ client: wsClient })],
  });
  return client;
}

function forgetAgentTrpc(agentId: string, client: AgentTrpcClient): void {
  if (clients.get(agentId) === client) clients.delete(agentId);
}

const clients = new Map<string, AgentTrpcClient>();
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
  let client = clients.get(agentId);
  if (!client) {
    client = createAgentTrpc(agentId);
    clients.set(agentId, client);
  }
  return client;
}
