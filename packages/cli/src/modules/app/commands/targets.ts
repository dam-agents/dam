import type { AgentEnvironmentView } from "api-server-api";
import type { AgentService } from "../../agent/index.js";
import { resolveAgentOrExit } from "../../agent/commands/errors.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import {
  EXIT_APP_NOT_FOUND,
  EXIT_INVALID_INPUT,
} from "../../shared/exit-codes.js";
import type { TrpcCommandDeps } from "../../shared/preflight.js";

export type AppCommandDeps = TrpcCommandDeps & {
  createAgentService: (host: string) => AgentService;
};

const AGENT_ID = /^agent-[0-9a-f]+$/;

/**
 * UNIT_BOUNDARY_DESCRIPTION: the Agent whose Apps a command acts on: the one
 * `--agent` names, by name or id, or else the Agent the CLI runs in, from
 * PLATFORM_AGENT_ID, which every agent's sandbox sets. A person at their own
 * machine names the Agent.
 */
export async function owningAgentIdOrExit(
  deps: AppCommandDeps,
  host: string,
  ref: string | undefined,
): Promise<string> {
  const named = ref ?? process.env.PLATFORM_AGENT_ID;
  if (!named) {
    process.stderr.write(
      "error: name the agent whose Apps these are with --agent <agent>\n",
    );
    process.exit(EXIT_INVALID_INPUT);
  }
  if (AGENT_ID.test(named)) return named;
  return (await resolveAgentOrExit(deps.createAgentService(host), named, host))
    .id;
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
