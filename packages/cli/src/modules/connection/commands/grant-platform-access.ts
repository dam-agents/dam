import type { ConnectionView, GrantScope } from "api-server-api";

const OWN_SCOPE: GrantScope = { kind: "platform", reach: "own" };
import type { AgentService } from "../../agent/index.js";
import { resolveAgentOrExit } from "../../agent/commands/errors.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";
import { EXIT_INVALID_INPUT, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { readBackWarning } from "./connect-account.js";
import { readAgentGrants } from "./resolve-agent-connections.js";

export type PlatformAccessChange = "as-itself" | "as-owner";

function describe(agent: string, scope: GrantScope | null): string {
  return scope === null
    ? `${agent} acts as you: it can do on the platform whatever you can`
    : `${agent} acts as itself, with a key of its own, which the platform lets do nothing`;
}

/** UNIT_BOUNDARY_DESCRIPTION: shows or sets one Agent's own scope on the platform Connection it holds: whether it calls the platform as itself, with an API key of its own that the platform admits to nothing, or as its owner, with the Connection's own key. The server lets only a signed-in owner set it, so the same command run by an Agent is refused there. */
export async function scopeGrantPlatformAccess(deps: {
  createAgentService: (host: string) => AgentService;
  trpc: TrpcClient;
  host: string;
  connection: ConnectionView;
  agentRef: string;
  change: PlatformAccessChange | null;
  json: boolean;
}): Promise<never> {
  const { trpc, host, connection, change, json } = deps;
  const agent = await resolveAgentOrExit(
    deps.createAgentService(host),
    deps.agentRef,
    host,
  );
  const stored = async (): Promise<GrantScope | null | undefined> => {
    const grants = await readAgentGrants(trpc, agent.id);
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
  if (change) {
    const sent = change === "as-itself" ? OWN_SCOPE : null;
    const res = await trpcCall(async () => {
      await trpc.connections.setGrantScope.mutate({
        agentId: agent.id,
        connectionId: connection.id,
        scope: sent,
      });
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
    access = read === undefined ? sent : read;
  }

  if (json) {
    return writeStdoutAndExit(
      `${JSON.stringify({ ...(change ? { ok: true } : {}), id: connection.id, name: connection.name, kind: "grant-scope", agentId: agent.id, agentName: agent.name, scope: access })}\n`,
      EXIT_SUCCESS,
    );
  }
  if (!change) {
    process.stderr.write(
      `hint: \`dam connection scope ${connection.name} --agent ${agent.name} --as-itself\` ` +
        "makes it call the platform as itself, and `--as-owner` as you\n",
    );
  }
  return writeStdoutAndExit(
    `${change ? "✓ Set " : ""}${connection.name} (${connection.id}): ${describe(agent.name, access)}\n`,
    EXIT_SUCCESS,
  );
}
