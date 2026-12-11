import { Command } from "commander";
import type { KbShareView } from "api-server-api";

import type { AgentService } from "../../agent/index.js";
import { resolveAgentOrExit } from "../../agent/commands/errors.js";
import {
  AGENT_OPTION,
  agentIdOrCallingAgentOrExit,
} from "../../agent/commands/calling-agent.js";
import { EXIT_SUCCESS } from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { printable } from "../../shared/printable.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";

interface Deps extends TrpcCommandDeps {
  createAgentService: (host: string) => AgentService;
}

type Opts = { server?: string; json?: boolean };

function renderShare(share: KbShareView): string {
  return [
    `Shared as "${printable(share.publicName ?? share.agentId)}", roots ${share.roots.map((r) => printable(r)).join(", ")}`,
    `Publish: ${share.publishState}${share.publishError ? ` (${printable(share.publishError)})` : ""}`,
    `Snapshot: ${share.snapshotCreatedAt ?? "none yet"}, ${String(share.documentCount ?? 0)} documents`,
    `Used: ${String(share.queryCount)} queries, last ${share.lastUsedAt ?? "never"}`,
  ]
    .map((line) => `${line}\n`)
    .join("");
}

export function buildStatusCommand(deps: Deps): Command {
  return new Command("status")
    .description(
      "Show whether a knowledge base is shared and, if so, its publish state, how fresh its snapshot is, how many documents it holds, and how it is used. The share link is never shown",
    )
    .argument(
      "<agent>",
      "Agent Ref — name or 'agent-…' ID of the knowledge base",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit { shared, share } as JSON")
    .action(async (ref: string, opts: Opts) => {
      const host = await resolveActiveHost(deps, opts.server);
      const agent = await resolveAgentOrExit(
        deps.createAgentService(host),
        ref,
        host,
      );
      const result = await trpcCall(() =>
        deps.buildTrpc(host).kbShares.status.query({ agentId: agent.id }),
      );
      exitOnServiceError(result, host);
      const share = result.value;
      if (opts.json)
        return writeStdoutAndExit(
          `${JSON.stringify(share === null ? { shared: false } : { shared: true, share })}\n`,
          EXIT_SUCCESS,
        );
      return writeStdoutAndExit(
        share === null
          ? `${printable(agent.name)} is not shared.\n`
          : renderShare(share),
        EXIT_SUCCESS,
      );
    });
}

export function buildRefreshCommand(deps: Deps): Command {
  return new Command("refresh")
    .description(
      "Publish a knowledge base's shared snapshot again now, so those it is shared with see its latest content without waiting for the automatic refresh. Only a knowledge base that is already shared; nothing starts a new share",
    )
    .option(...AGENT_OPTION)
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit { share } as JSON")
    .action(async (opts: Opts & { agent?: string }) => {
      const host = await resolveActiveHost(deps, opts.server);
      const agentId = await agentIdOrCallingAgentOrExit(
        deps.createAgentService,
        host,
        opts.agent,
        "name the knowledge base with --agent <agent>",
      );
      const result = await trpcCall(() =>
        deps.buildTrpc(host).kbShares.republish.mutate({ agentId }),
      );
      exitOnServiceError(result, host);
      if (opts.json)
        return writeStdoutAndExit(
          `${JSON.stringify({ share: result.value })}\n`,
          EXIT_SUCCESS,
        );
      return writeStdoutAndExit(
        `Publishing again.\n${renderShare(result.value)}`,
        EXIT_SUCCESS,
      );
    });
}
