import { Command } from "commander";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { EXIT_INVALID_INPUT, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import {
  CONNECTION_ID_PREFIX,
  resolveConnectionRef,
} from "../domain/connection-ref.js";
import {
  resolveAgentConnections,
  type ConnectionCommandDeps,
} from "./resolve-agent-connections.js";

const collect = (v: string, acc: string[]): string[] => [...acc, v];

export function buildRevokeCommand(deps: ConnectionCommandDeps): Command {
  return new Command("revoke")
    .description(
      "Revoke one or more connections from an Agent. Idempotent — revoking an ungranted id exits 0.",
    )
    .argument("<agent>", "Agent Ref — name or 'agent-…' ID")
    .option(
      "--connection <id-or-name>",
      "connection id or unique name to revoke (repeatable)",
      collect,
      [] as string[],
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit { ok, agentId, connectionIds } as JSON")
    .addHelpText(
      "after",
      "\nExamples:\n" +
        "  dam connection revoke my-agent --connection github\n" +
        "  dam connection revoke my-agent --connection github --connection spotify\n",
    )
    .action(
      async (
        ref: string,
        opts: { connection: string[]; server?: string; json?: boolean },
      ) => {
        const requested = opts.connection;
        if (requested.length === 0) {
          process.stderr.write(
            "error: pass at least one --connection <id-or-name>\n",
          );
          process.exit(EXIT_INVALID_INPUT);
        }

        const { host, agent, trpc, connections, among } =
          await resolveAgentConnections(deps, ref, opts.server, "holder");
        const connectionIds: string[] = [];
        const unknown: string[] = [];
        for (const r of requested) {
          const match = resolveConnectionRef(connections, r);
          if (match) connectionIds.push(match.id);
          else if (r.startsWith(CONNECTION_ID_PREFIX)) connectionIds.push(r);
          else unknown.push(r);
        }
        if (unknown.length > 0) {
          process.stderr.write(
            among.kind === "account"
              ? `error: unknown connection name: ${unknown.join(", ")}\n` +
                  "hint: run `dam connection list` to see ids and names\n"
              : `error: ${agent.name} holds no connection named: ${unknown.join(", ")}\n` +
                  `hint: run \`dam connection list ${agent.name}\` to see what it holds\n`,
          );
          process.exit(EXIT_INVALID_INPUT);
        }

        /* UNIT_BOUNDARY_DESCRIPTION: the revoke is sent as a change that names only the connections taken, so the command never rewrites or removes a grant it did not name. The set it prints is what the Agent held before, without those. */
        const res = await trpcCall(async () => {
          const drop = new Set(connectionIds);
          const current = (
            await trpc.connections.getAgentConnections.query({
              agentId: agent.id,
            })
          ).connections.map((c) => c.connectionId);
          await trpc.connections.updateAgentConnections.mutate({
            agentId: agent.id,
            grant: [],
            revoke: connectionIds,
          });
          return current.filter((id) => !drop.has(id)) as readonly string[];
        });
        exitOnServiceError(res, host);

        if (opts.json) {
          process.stdout.write(
            `${JSON.stringify({ ok: true, agentId: agent.id, connectionIds: res.value })}\n`,
          );
        } else {
          process.stdout.write(
            `✓ Revoked connection(s) from ${agent.name}. Agent now has ${res.value.length}.\n`,
          );
        }
        process.exit(EXIT_SUCCESS);
      },
    );
}
