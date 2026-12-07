import { Command } from "commander";
import type {
  ConnectionView,
  GrantScope,
  GrantToolAccess,
} from "api-server-api";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";
import { EXIT_INVALID_INPUT, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import {
  audienceOf,
  type SharingService,
  sharedConnectionNames,
  sharingUnchecked,
  sharingWarning,
} from "../../sharing/index.js";
import { resolveConnectionRef } from "../domain/connection-ref.js";
import {
  formatToolAccess,
  writesWithoutAsking,
  writesWithoutAskingNote,
} from "../domain/grant-tool-access.js";
import { grantReach, grantScopeKindOf } from "../domain/github-grant.js";
import {
  parentKindOf,
  parentLabel,
  scopeFlagsHint,
} from "../domain/github-parent.js";
import type { AgentGrant } from "../domain/default-account.js";
import {
  readAgentGrants,
  resolveAgentConnections,
  type ConnectionCommandDeps,
} from "./resolve-agent-connections.js";

const collect = (v: string, acc: string[]): string[] => [...acc, v];

export function buildGrantCommand(
  deps: ConnectionCommandDeps & {
    createSharingService: (host: string) => SharingService;
  },
): Command {
  return new Command("grant")
    .description("Grant one or more connections to an Agent")
    .argument("<agent>", "Agent Ref — name or 'agent-…' ID")
    .option(
      "--connection <id-or-name>",
      "connection id or unique name to grant (repeatable)",
      collect,
      [] as string[],
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option(
      "--json",
      "emit { ok, agentId, connectionIds, grantToolAccess?, grantScopes? } as JSON; grantToolAccess maps each MCP connection " +
        "granted here to the agent's tool access on it, { read, write, overrides }, and grantScopes each GitHub sign-in or " +
        "installation granted here to the scope on the agent's grant, null for full access",
    )
    .addHelpText(
      "after",
      "\nGranting a GitHub sign-in or GitHub App installation gives the agent\n" +
        "everything it reaches. To limit the agent, use\n" +
        "`dam connection scope <sign-in or installation> --agent <agent>` with the\n" +
        "scope flags: it gives an agent that does not hold it yet the sign-in or\n" +
        "installation with that scope in one step. A grant never widens an agent that\n" +
        "holds it with a scope already; the command prints what the agent reaches.\n" +
        "\nAn MCP connection the gateway reads gives the agent its own tool access, and\n" +
        "the grant prints what the agent starts with; change it with\n" +
        "`dam connection scope <connection> --agent <agent>`.\n" +
        "\nExamples:\n" +
        "  dam connection grant my-agent --connection github\n" +
        "  dam connection grant my-agent --connection github --connection spotify\n",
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

        const { host, agent, trpc, connections } =
          await resolveAgentConnections(deps, ref, opts.server);
        const connectionIds: string[] = [];
        const unknown: string[] = [];
        for (const r of requested) {
          const match = resolveConnectionRef(connections, r);
          if (match) connectionIds.push(match.id);
          else unknown.push(r);
        }
        if (unknown.length > 0) {
          process.stderr.write(
            `error: unknown connection id or name: ${unknown.join(", ")}\n`,
          );
          process.stderr.write(
            "hint: run `dam connection list` to see ids and names\n",
          );
          process.exit(EXIT_INVALID_INPUT);
        }

        const res = await trpcCall(async () => {
          const current = (
            await trpc.connections.getAgentConnections.query({
              agentId: agent.id,
            })
          ).connections.map((c) => c.connectionId);
          const next = Array.from(new Set([...current, ...connectionIds]));
          await trpc.connections.setAgentConnections.mutate({
            agentId: agent.id,
            connectionIds: next,
          });
          return next as readonly string[];
        });
        exitOnServiceError(res, host);

        const named = connections.filter((c) => connectionIds.includes(c.id));
        const mcp = named.filter((c) => c.toolAccess !== undefined);
        const accounts = named.filter((c) => grantScopeKindOf(c) !== undefined);
        const after = await grantsAfter(
          trpc,
          agent,
          mcp.length > 0 || accounts.length > 0,
        );
        const access = toolAccessOf(after, mcp);
        const reach = accountScopesOf(after, accounts);
        if (opts.json) {
          process.stdout.write(
            `${JSON.stringify({ ok: true, agentId: agent.id, connectionIds: res.value, ...(access.size > 0 && { grantToolAccess: Object.fromEntries(access) }), ...(reach.size > 0 && { grantScopes: Object.fromEntries(reach) }) })}\n`,
          );
        } else {
          process.stdout.write(
            `✓ Granted to ${agent.name}. Agent now has ${res.value.length} connection(s).\n`,
          );
          const held = accounts.flatMap((c) => {
            const scope = reach.get(c.id);
            return scope === undefined ? [] : [{ account: c, scope }];
          });
          if (held.length > 0) {
            process.stdout.write(
              `What ${agent.name} reaches on GitHub:\n` +
                held
                  .map(
                    ({ account: c, scope }) =>
                      `  ${c.name} (${c.id}): ${grantReach(c, scope)}\n`,
                  )
                  .join(""),
            );
            for (const { account: c, scope } of held) {
              if (scope !== null) continue;
              process.stderr.write(
                `note: ${agent.name} reaches everything the ${parentLabel(c)} ${c.name} reaches.\n` +
                  `  Limit it with \`dam connection scope ${c.name} --agent ${agent.name} ${scopeFlagsHint(parentKindOf(c))}\`.\n`,
              );
            }
          }
          const started = mcp.flatMap((c) => {
            const granted = access.get(c.id);
            return granted ? [{ connection: c, granted }] : [];
          });
          if (started.length > 0) {
            process.stdout.write(
              `Tool access of ${agent.name}:\n` +
                started
                  .map(
                    ({ connection: c, granted }) =>
                      `  ${c.name} (${c.id}): ${formatToolAccess(granted)}\n`,
                  )
                  .join(""),
            );
            for (const { connection: c, granted } of started) {
              if (writesWithoutAsking(granted, c.toolAccess?.tools ?? null)) {
                process.stderr.write(
                  writesWithoutAskingNote(agent.name, c.name),
                );
              }
            }
            process.stderr.write(
              `hint: \`dam connection scope <connection> --agent ${agent.name}\` changes it\n`,
            );
          }
        }
        const shared = sharedConnectionNames(
          connections.filter((c) => connectionIds.includes(c.id)),
        );
        if (shared.length > 0) {
          const chats = await deps
            .createSharingService(host)
            .telegramChats(agent.id);
          if (!chats.ok)
            process.stderr.write(
              sharingUnchecked(agent.name, chats.error.reason),
            );
          const warning = sharingWarning(
            agent.name,
            audienceOf(agent, chats.ok ? chats.value : []),
            { connections: shared, satellites: [] },
          );
          if (warning) process.stderr.write(warning);
        }
        process.exit(EXIT_SUCCESS);
      },
    );
}

/* UNIT_BOUNDARY_DESCRIPTION: the Agent's grants as the server stored them, read once after the grant when something granted has more to show than its name. A read that fails is said, and nothing is shown for it. */
async function grantsAfter(
  trpc: TrpcClient,
  agent: { id: string; name: string },
  wanted: boolean,
): Promise<readonly AgentGrant[] | null> {
  if (!wanted) return null;
  const grants = await readAgentGrants(trpc, agent.id);
  if (grants.ok) return grants.value;
  process.stderr.write(
    `note: couldn't read what the agent got after the grant (${grants.error.reason}); ` +
      `see it with \`dam connection list ${agent.name}\`\n`,
  );
  return null;
}

function toolAccessOf(
  grants: readonly AgentGrant[] | null,
  mcp: readonly ConnectionView[],
): Map<string, GrantToolAccess> {
  const ids = new Set(mcp.map((c) => c.id));
  return new Map(
    (grants ?? []).flatMap((g) =>
      g.toolAccess && ids.has(g.connectionId)
        ? [[g.connectionId, g.toolAccess] as const]
        : [],
    ),
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: the scope on the Agent's grant of each GitHub account named in the command: null for a grant with none, which reaches everything the account does. */
function accountScopesOf(
  grants: readonly AgentGrant[] | null,
  accounts: readonly ConnectionView[],
): Map<string, GrantScope | null> {
  const ids = new Set(accounts.map((c) => c.id));
  return new Map(
    (grants ?? []).flatMap((g) =>
      ids.has(g.connectionId)
        ? [[g.connectionId, g.scope ?? null] as const]
        : [],
    ),
  );
}
