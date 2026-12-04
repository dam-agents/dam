import { Command } from "commander";
import {
  AGENT_KEY_SCOPES,
  KEY_SCOPES,
  keyScopeSchema,
  type Scope,
} from "api-server-api";
import type { ConfigService } from "../../cli/index.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";
import { printTrpcError } from "../../shared/trpc/print.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
} from "../../shared/exit-codes.js";

export interface TokenCreateCommandDeps {
  configService: ConfigService;
  buildTrpc: (host: string) => TrpcClient;
}

/* UNIT_BOUNDARY_DESCRIPTION: the scopes a flag names, each checked against the scopes a key of that kind may hold. An unknown scope, or one an Agent key may not hold, ends the command with the list it may name. */
function parseScopes(
  flag: string,
  given: readonly string[],
  allowed: readonly Scope[],
): Scope[] {
  const parsed: Scope[] = [];
  for (const s of given) {
    const r = keyScopeSchema.safeParse(s);
    if (!r.success || !allowed.includes(r.data)) {
      process.stderr.write(
        `error: ${flag} "${s}" is not a scope this key may hold. Valid: ${allowed.join(", ")}\n`,
      );
      process.exit(EXIT_INVALID_INPUT);
    }
    parsed.push(r.data);
  }
  return parsed;
}

export function buildTokenCreateCommand(deps: TokenCreateCommandDeps): Command {
  return new Command("create")
    .description(
      "Mint a new API key. Without --agent it is an owner key: it holds its scopes on all your agents and your account. With --agent it is an agent key: it holds its scopes on that one agent, and --sub-agent-scope on that agent's sub-agents. The plaintext token is printed once on stderr — copy it now, it cannot be recovered.",
    )
    .requiredOption("--name <name>", "human-readable label")
    .option(
      "--scope <scope...>",
      `what the key holds (${KEY_SCOPES.join(" | ")}); repeatable`,
    )
    .option(
      "--agent <agent-id>",
      "make an agent key for this one agent; its scopes apply to that agent alone",
    )
    .option(
      "--sub-agent-scope <scope...>",
      "with --agent: what the key holds on that agent's sub-agents; repeatable",
    )
    .option(
      "--expires <iso>",
      "expiration timestamp in ISO 8601, e.g. 2026-12-31T00:00:00Z",
    )
    .option("--json", "emit the result as JSON (still warns on stderr)")
    .action(
      async (opts: {
        name: string;
        scope?: string[];
        agent?: string;
        subAgentScope?: string[];
        expires?: string;
        json?: boolean;
      }) => {
        if (opts.subAgentScope && !opts.agent) {
          process.stderr.write(
            "error: --sub-agent-scope needs --agent: only an agent key holds scopes on sub-agents\n",
          );
          process.exit(EXIT_INVALID_INPUT);
        }
        const scopes = parseScopes(
          "--scope",
          opts.scope ?? [],
          opts.agent ? AGENT_KEY_SCOPES.itself : KEY_SCOPES,
        );
        const subAgentScopes = opts.subAgentScope
          ? parseScopes(
              "--sub-agent-scope",
              opts.subAgentScope,
              AGENT_KEY_SCOPES.subAgents,
            )
          : undefined;
        if (scopes.length === 0 && (subAgentScopes?.length ?? 0) === 0) {
          process.stderr.write(
            "error: a key needs at least one scope; pass --scope\n",
          );
          process.exit(EXIT_INVALID_INPUT);
        }

        const resolved = await deps.configService.getResolved({});
        if (!resolved.ok) {
          process.stderr.write(
            "error: no server configured; pass `--server <url>` or run `dam config set server <url>`\n",
          );
          process.exit(EXIT_INVALID_INPUT);
        }

        const trpc = deps.buildTrpc(resolved.value.server);
        try {
          const result = await trpc.apiKeys.create.mutate({
            name: opts.name,
            scopes,
            ...(opts.agent ? { agentId: opts.agent } : {}),
            ...(subAgentScopes ? { subAgentScopes } : {}),
            ...(opts.expires ? { expiresAt: opts.expires } : {}),
          });

          if (opts.json) {
            process.stdout.write(
              `${JSON.stringify({ ...result.key, plaintext: result.plaintext })}\n`,
            );
          } else {
            process.stderr.write(
              "⚠ Copy this token now. It will never be shown again.\n",
            );
            process.stderr.write(`${result.plaintext}\n`);
            process.stderr.write(`id: ${result.key.id}\n`);
            process.stderr.write(`name: ${result.key.name}\n`);
            if (result.key.agentId) {
              process.stderr.write(`agent: ${result.key.agentId}\n`);
              process.stderr.write(`scopes: ${result.key.scopes.join(", ")}\n`);
              process.stderr.write(
                `sub-agent scopes: ${(result.key.subAgentScopes ?? []).join(", ")}\n`,
              );
            } else {
              process.stderr.write(
                "agents: all your agents and your account\n",
              );
              process.stderr.write(`scopes: ${result.key.scopes.join(", ")}\n`);
            }
            if (result.key.expiresAt)
              process.stderr.write(`expires: ${result.key.expiresAt}\n`);
          }
        } catch (err) {
          printTrpcError(err, resolved.value.server);
          process.exit(EXIT_RUNTIME_FAILURE);
        }
      },
    );
}
