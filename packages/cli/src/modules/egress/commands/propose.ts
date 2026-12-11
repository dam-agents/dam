import { Command } from "commander";
import type { EgressProposalInput, EgressProposalState } from "api-server-api";

import type { AgentService } from "../../agent/index.js";
import {
  AGENT_OPTION,
  agentIdOrCallingAgentOrExit,
} from "../../agent/commands/calling-agent.js";
import { EXIT_INVALID_INPUT, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { printable } from "../../shared/printable.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";

export type ProposeDeps = TrpcCommandDeps & {
  createAgentService: (host: string) => AgentService;
};

type Opts = { server?: string; json?: boolean; agent?: string };

const SERVER = [
  "--server <url>",
  "override the configured server URL for this call",
] as const;

async function call<T>(
  deps: ProposeDeps,
  opts: Opts,
  fn: (trpc: TrpcClient, agentId: string) => Promise<T>,
): Promise<T> {
  const host = await resolveActiveHost(deps, opts.server);
  const agentId = await agentIdOrCallingAgentOrExit(
    deps.createAgentService,
    host,
    opts.agent,
    "name the agent the rule is for with --agent <agent>",
  );
  const result = await trpcCall(() => fn(deps.buildTrpc(host), agentId));
  exitOnServiceError(result, host);
  return result.value;
}

/* UNIT_BOUNDARY_DESCRIPTION: a proposal's state as a person reads it, with the command that reads it again while it waits. */
export function renderProposal(state: EgressProposalState): string {
  if (state.status === "already-allowed")
    return "A rule already lets this through; nothing was proposed.\n";
  const line = `Proposal ${printable(state.id)}: ${state.status}\n`;
  return state.status === "pending"
    ? `${line}The owner sees it where waiting approvals show; \`dam network proposal-status ${printable(state.id)}\` says the verdict.\n`
    : line;
}

export function buildProposeCommand(deps: ProposeDeps): Command {
  return new Command("propose")
    .description(
      "Propose a network rule for an agent to its owner before the agent needs it, e.g. for a job that runs while nobody watches. Only the owner's verdict writes the rule; keep it as narrow as the work needs. Proposing the same rule again joins the open proposal, and a proposal expires after seven days",
    )
    .argument("<host>", "the host, e.g. api.example.com, or a *.wildcard")
    .requiredOption(
      "--reason <text>",
      "one sentence the owner reads: what the agent needs the host for",
    )
    .option("--method <m>", "the HTTP method, or * for any (default: *)")
    .option(
      "--path <p>",
      "the path, starting with /; * matches anything, the query too (default: *)",
    )
    .option(
      "--port <n>",
      "the port; without one the rule covers 443 over TLS or 80 over plain HTTP",
    )
    .option(...AGENT_OPTION)
    .option(...SERVER)
    .option("--json", "emit { id, status } as JSON")
    .addHelpText(
      "after",
      "\nExamples:\n" +
        '  dam network propose api.example.com --reason "The nightly report reads its API"\n' +
        '  dam network propose api.example.com --method GET --path "/v1/*" --reason "…"\n',
    )
    .action(
      async (
        hostName: string,
        opts: Opts & {
          reason: string;
          method?: string;
          path?: string;
          port?: string;
        },
      ) => {
        const port = opts.port === undefined ? undefined : Number(opts.port);
        if (port !== undefined && !Number.isInteger(port)) {
          process.stderr.write(
            `error: --port must be a whole number, not "${printable(opts.port ?? "")}"\n`,
          );
          process.exit(EXIT_INVALID_INPUT);
        }
        const state = await call(deps, opts, (trpc, agentId) =>
          trpc.egressRules.propose.mutate({
            agentId,
            host: hostName,
            reason: opts.reason,
            ...(opts.method !== undefined && {
              method:
                opts.method.toUpperCase() as EgressProposalInput["method"],
            }),
            ...(opts.path !== undefined && { path: opts.path }),
            ...(port !== undefined && { port }),
          }),
        );
        return writeStdoutAndExit(
          opts.json ? `${JSON.stringify(state)}\n` : renderProposal(state),
          EXIT_SUCCESS,
        );
      },
    );
}

export function buildProposalStatusCommand(deps: ProposeDeps): Command {
  return new Command("proposal-status")
    .description(
      "Show where a network rule proposed for an agent stands: pending, allowed, declined, or expired after seven days",
    )
    .argument("<id>", "the id `dam network propose` printed")
    .option(...AGENT_OPTION)
    .option(...SERVER)
    .option("--json", "emit { id, status } as JSON")
    .action(async (id: string, opts: Opts) => {
      const state = await call(deps, opts, (trpc, agentId) =>
        trpc.egressRules.proposalStatus.query({ agentId, id }),
      );
      return writeStdoutAndExit(
        opts.json ? `${JSON.stringify(state)}\n` : renderProposal(state),
        EXIT_SUCCESS,
      );
    });
}
