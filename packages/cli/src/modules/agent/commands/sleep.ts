import { Command } from "commander";
import type { CompatService, ConfigService } from "../../cli/index.js";
import type { AgentService } from "../services/agent-service.js";
import { resolveActiveHost } from "../../shared/preflight.js";
import { resolveAgentOrExit } from "./errors.js";
import { printServiceError } from "../../shared/trpc/print.js";
import {
  EXIT_AGENT_NOT_RESOLVED,
  EXIT_RUNTIME_FAILURE,
  EXIT_SUCCESS,
} from "../../shared/exit-codes.js";

type SleepDeps = {
  compatService: CompatService;
  configService: ConfigService;
  createAgentService: (host: string) => AgentService;
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: `dam agent sleep` and `dam agent wake`: put an
 * Agent to sleep, or wake it, as its owner, an editor, or an Agent on its
 * own sub-agent may. Neither enables a disabled Agent: a wake of one is
 * refused with the reason, since only a person enables it.
 */
export function buildSleepCommand(deps: SleepDeps, awake: boolean): Command {
  const verb = awake ? "wake" : "sleep";
  return new Command(verb)
    .description(
      awake
        ? "Wake a sleeping Agent; a disabled one stays disabled"
        : "Put an Agent to sleep; its next use wakes it",
    )
    .argument("<ref>", "Agent Ref — name or 'agent-…' ID")
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit raw Agent JSON")
    .addHelpText("after", `\nExamples:\n  dam agent ${verb} my-agent\n`)
    .action(async (ref: string, opts: { server?: string; json?: boolean }) => {
      const host = await resolveActiveHost(deps, opts.server);
      const svc = deps.createAgentService(host);
      const agent = await resolveAgentOrExit(svc, ref, host);

      const result = await (awake ? svc.wake(agent.id) : svc.sleep(agent.id));
      if (!result.ok) {
        if (result.error.kind === "not-found") {
          process.stderr.write(`error: no agent with id \`${agent.id}\`\n`);
          process.exit(EXIT_AGENT_NOT_RESOLVED);
        }
        printServiceError(result.error, host);
        process.exit(EXIT_RUNTIME_FAILURE);
      }

      process.stdout.write(
        opts.json
          ? `${JSON.stringify(result.value)}\n`
          : awake
            ? `✓ Woke agent "${agent.name}". State: ${result.value.state}.\n`
            : `✓ Put agent "${agent.name}" to sleep. Its next use wakes it.\n`,
      );
      process.exit(EXIT_SUCCESS);
    });
}
