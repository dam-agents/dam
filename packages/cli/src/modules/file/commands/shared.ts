import type { TokenProvider } from "../../auth/index.js";
import type { CompatService, ConfigService } from "../../cli/index.js";
import type { AgentService } from "../../agent/index.js";
import type { AgentView } from "../../agent/domain/agent-view.js";
import { resolveAgentOrExit } from "../../agent/commands/errors.js";
import { resolveActiveHost } from "../../shared/preflight.js";
import { serverDetail } from "../../shared/trpc/print.js";
import {
  createAgentTrpcClient,
  createServerFetch,
  type AgentTrpcClient,
} from "../../shared/trpc/trpc-client.js";
import {
  createFileTransfer,
  type FileTransfer,
} from "../infrastructure/transfer.js";

export interface FileCommandDeps {
  tokenProvider: TokenProvider;
  configService: ConfigService;
  compatService: CompatService;
  createAgentService: (host: string) => AgentService;
}

export async function openAgentFilesClient(
  deps: FileCommandDeps,
  ref: string,
  server?: string,
): Promise<{
  host: string;
  svc: AgentService;
  agent: AgentView;
  trpc: AgentTrpcClient;
  transfer: FileTransfer;
}> {
  const host = await resolveActiveHost(deps, server);
  const svc = deps.createAgentService(host);
  const agent = await resolveAgentOrExit(svc, ref, host);
  const trpc = createAgentTrpcClient({
    host,
    agentId: agent.id,
    tokenProvider: deps.tokenProvider,
  });
  const transfer = createFileTransfer({
    agentId: agent.id,
    request: createServerFetch({ host, tokenProvider: deps.tokenProvider }),
  });
  return { host, svc, agent, trpc, transfer };
}

export function payloadTooLargeMessage(path: string, e: unknown): string {
  const detail = serverDetail(e);
  return (
    `error: ${path} exceeds the server's per-file cap` +
    (detail ? ` (${detail})` : "") +
    ". This agent or server runs an older version that takes no larger file; update it and try again.\n"
  );
}
