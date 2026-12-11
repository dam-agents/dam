import type { AgentEnvironmentView } from "api-server-api";
import type { AgentService } from "../../agent/index.js";
import { agentIdOrCallingAgentOrExit } from "../../agent/commands/calling-agent.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { EXIT_APP_NOT_FOUND } from "../../shared/exit-codes.js";
import type { TrpcCommandDeps } from "../../shared/preflight.js";

export type AppCommandDeps = TrpcCommandDeps & {
  createAgentService: (host: string) => AgentService;
};

/* UNIT_BOUNDARY_DESCRIPTION: the Agent whose Apps a command acts on: the one `--agent` names, or else the Agent the CLI runs in. A person at their own machine names the Agent. */
export function owningAgentIdOrExit(
  deps: AppCommandDeps,
  host: string,
  ref: string | undefined,
): Promise<string> {
  return agentIdOrCallingAgentOrExit(
    deps.createAgentService,
    host,
    ref,
    "name the agent whose Apps these are with --agent <agent>",
  );
}

// UNIT_BOUNDARY_DESCRIPTION: one of the Agent's own Apps by its name, or the command ends with the exit code for an App not found.
export async function appByNameOrExit(
  deps: AppCommandDeps,
  host: string,
  owningAgentId: string,
  name: string,
): Promise<AgentEnvironmentView> {
  const result = await trpcCall(() =>
    deps.buildTrpc(host).apps.ofAgent.query({ owningAgentId }),
  );
  exitOnServiceError(result, host);
  const found = result.value.find((app) => app.name === name);
  if (!found) {
    process.stderr.write(
      `error: no App named ${name}; \`dam app list\` shows the Apps there are\n`,
    );
    process.exit(EXIT_APP_NOT_FOUND);
  }
  return found;
}

// UNIT_BOUNDARY_DESCRIPTION: what a person or an agent types to enter an App over the App Link, from the Agent that owns it.
export function sshShortcut(name: string): string {
  return `ssh app-${name}`;
}
