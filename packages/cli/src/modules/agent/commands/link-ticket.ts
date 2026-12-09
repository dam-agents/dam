import { Command } from "commander";
import type { CompatService, ConfigService } from "../../cli/index.js";
import type { AgentService } from "../services/agent-service.js";
import { resolveActiveHost } from "../../shared/preflight.js";
import { printServiceError } from "../../shared/trpc/print.js";
import {
  EXIT_AGENT_NOT_RESOLVED,
  EXIT_RUNTIME_FAILURE,
  EXIT_SUCCESS,
} from "../../shared/exit-codes.js";

type LinkTicketDeps = {
  compatService: CompatService;
  configService: ConfigService;
  createAgentService: (host: string) => AgentService;
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: `dam agent link-ticket`: asks the platform for
 * the one-time ticket that lets the calling Agent's machine open one link
 * into another Agent's machine, and prints it alone, for the program that
 * shows it to the VM runner. Its caller is `ssh sub-<id>` and
 * `ssh env-<name>` inside an Agent's machine. It takes the Agent's id as it
 * is, with no lookup by name, since it runs once for every connection. The
 * platform gives a ticket only to an Agent's own key, for a machine that
 * Agent may open a terminal in; every other caller gets the platform's
 * refusal, printed as it came.
 */
export function buildLinkTicketCommand(deps: LinkTicketDeps): Command {
  return new Command("link-ticket")
    .description(
      "Print a one-time ticket that lets this agent's machine open a link into another agent's machine (used by `ssh sub-<id>`)",
    )
    .argument("<id>", "the 'agent-…' ID of the agent to enter")
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit the ticket and its expiry as JSON")
    .addHelpText(
      "after",
      "\nRun inside an agent's machine. A ticket is good once, from this machine, for half a minute.\n",
    )
    .action(async (id: string, opts: { server?: string; json?: boolean }) => {
      const host = await resolveActiveHost(deps, opts.server);
      const result = await deps.createAgentService(host).linkTicket(id);
      if (!result.ok) {
        if (result.error.kind === "not-found") {
          process.stderr.write(
            `error: \`${id}\` is not an agent this agent may enter: an agent enters only its own sub-agents and Environments\n`,
          );
          process.exit(EXIT_AGENT_NOT_RESOLVED);
        }
        printServiceError(result.error, host);
        process.exit(EXIT_RUNTIME_FAILURE);
      }
      process.stdout.write(
        opts.json
          ? `${JSON.stringify(result.value)}\n`
          : `${result.value.ticket}\n`,
      );
      process.exit(EXIT_SUCCESS);
    });
}
