import type { AgentService } from "../services/agent-service.js";
import { EXIT_INVALID_INPUT } from "../../shared/exit-codes.js";
import { resolveAgentOrExit } from "./errors.js";

const AGENT_ID = /^agent-[0-9a-f]+$/;

/**
 * UNIT_BOUNDARY_DESCRIPTION: the Agent a command acts on: the one `--agent`
 * names, by name or id, or else the Agent the CLI runs in, from
 * PLATFORM_AGENT_ID, which every agent's sandbox sets. Naming neither ends
 * the command, saying what to name. The server decides what the caller may
 * reach; this only says which Agent the call names.
 */
export async function agentIdOrCallingAgentOrExit(
  createAgentService: (host: string) => AgentService,
  host: string,
  ref: string | undefined,
  missing: string,
): Promise<string> {
  const named = ref?.trim() || process.env.PLATFORM_AGENT_ID?.trim();
  if (!named) {
    process.stderr.write(`error: ${missing}\n`);
    process.exit(EXIT_INVALID_INPUT);
  }
  if (AGENT_ID.test(named)) return named;
  return (await resolveAgentOrExit(createAgentService(host), named, host)).id;
}

export const AGENT_OPTION = [
  "--agent <agent>",
  "the agent it acts on, by name or 'agent-…' ID (default: the agent it runs in, from PLATFORM_AGENT_ID)",
] as const;
