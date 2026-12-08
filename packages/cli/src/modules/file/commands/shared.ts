import type { TokenProvider } from "../../auth/index.js";
import type { CompatService, ConfigService } from "../../cli/index.js";
import type { AgentService } from "../../agent/index.js";
import type { AgentView } from "../../agent/domain/agent-view.js";
import { resolveAgentOrExit } from "../../agent/commands/errors.js";
import { resolveActiveHost } from "../../shared/preflight.js";
import { serverDetail } from "../../shared/trpc/print.js";
import {
  createAgentTrpcClient,
  type AgentTrpcClient,
} from "../../shared/trpc/trpc-client.js";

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
}> {
  const host = await resolveActiveHost(deps, server);
  const svc = deps.createAgentService(host);
  const agent = await resolveAgentOrExit(svc, ref, host);
  const trpc = createAgentTrpcClient({
    host,
    agentId: agent.id,
    tokenProvider: deps.tokenProvider,
  });
  return { host, svc, agent, trpc };
}

export function payloadTooLargeMessage(
  path: string,
  e: unknown,
  suffix = "",
): string {
  const detail = serverDetail(e);
  return (
    `error: ${path} exceeds the server's per-file cap` +
    (detail ? ` (${detail})` : "") +
    `. Streaming transfer for individual large files isn't implemented yet${suffix}.\n`
  );
}
