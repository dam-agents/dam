import type { ConnectionView, GrantScope } from "api-server-api";

const OWN_SCOPE: GrantScope = { kind: "platform", reach: "own" };
import type { AgentService } from "../../agent/index.js";
import { resolveAgentOrExit } from "../../agent/commands/errors.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { EXIT_INVALID_INPUT, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import type { ConnectionService } from "../services/connection-service.js";
import { readBackWarning } from "./connect-account.js";

function describe(agent: string, scope: GrantScope | null): string {
  return scope === null
    ? `${agent} acts as you: it can do on the platform whatever you can`
    : `${agent} acts as itself, with a key of its own, which the platform lets do nothing`;
}

/** UNIT_BOUNDARY_DESCRIPTION: shows how one Agent calls the platform through the platform Connection it holds, as itself with an API key of its own or as its owner with the Connection's own key, and with `asItself` makes it call as itself. Nothing here gives an Agent its owner's access: the platform alone does, to the assistant it makes. The server lets only a signed-in owner set it, so the same command run by an Agent is refused there. */
export async function scopeGrantPlatformAccess(deps: {
  createAgentService: (host: string) => AgentService;
  svc: ConnectionService;
  host: string;
  connection: ConnectionView;
  agentRef: string;
  asItself: boolean;
  json: boolean;
}): Promise<never> {
  const { svc, host, connection, asItself, json } = deps;
  const agent = await resolveAgentOrExit(
    deps.createAgentService(host),
    deps.agentRef,
    host,
  );
  const stored = async (): Promise<GrantScope | null | undefined> => {
    const grants = await svc.agentGrants(agent.id);
    exitOnServiceError(grants, host);
    const grant = grants.value.find((g) => g.connectionId === connection.id);
    return grant === undefined ? undefined : (grant.scope ?? null);
  };
  const current = await stored();
  if (current === undefined) {
    process.stderr.write(
      `error: ${agent.name} does not hold ${connection.name}\n` +
        `hint: grant it with \`dam connection grant ${agent.name} --connection ${connection.name}\`\n`,
    );
    process.exit(EXIT_INVALID_INPUT);
  }

  let access = current;
  if (asItself) {
    const res = await svc.setGrantScope({
      agentId: agent.id,
      connectionId: connection.id,
      scope: OWN_SCOPE,
    });
    exitOnServiceError(res, host);
    const read = await stored();
    if (read === undefined)
      process.stderr.write(
        readBackWarning(
          connection.name,
          "its grant to the agent was not found",
          "changing",
        ),
      );
    access = read === undefined ? OWN_SCOPE : read;
  }

  if (json) {
    return writeStdoutAndExit(
      `${JSON.stringify({ ...(asItself ? { ok: true } : {}), id: connection.id, name: connection.name, kind: "grant-scope", agentId: agent.id, agentName: agent.name, scope: access })}\n`,
      EXIT_SUCCESS,
    );
  }
  if (!asItself && access === null) {
    process.stderr.write(
      `hint: \`dam connection scope ${connection.name} --agent ${agent.name} --as-itself\` ` +
        "makes it call the platform as itself; nothing gives it your access back\n",
    );
  }
  return writeStdoutAndExit(
    `${asItself ? "✓ Set " : ""}${connection.name} (${connection.id}): ${describe(agent.name, access)}\n`,
    EXIT_SUCCESS,
  );
}
