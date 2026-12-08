import { Command } from "commander";
import { isPermission, KEY_PERMISSIONS, type Permission } from "api-server-api";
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

/* UNIT_BOUNDARY_DESCRIPTION: the permission names a flag gives, each a name of the permission table. An unknown name ends the command with the names a key may hold. Which of them this key may hold is the server's to decide: it refuses the key, naming the first permission out of place. */
function parsePermissions(
  flag: string,
  given: readonly string[],
): Permission[] {
  for (const name of given)
    if (!isPermission(name)) {
      process.stderr.write(
        `error: ${flag} "${name}" is not a permission. A key may hold: ${KEY_PERMISSIONS.join(", ")}\n`,
      );
      process.exit(EXIT_INVALID_INPUT);
    }
  return given.filter(isPermission);
}

export function buildTokenCreateCommand(deps: TokenCreateCommandDeps): Command {
  return new Command("create")
    .description(
      "Mint a new API key. Without --agent it acts as you: it holds its permissions on your account and all your agents. With --agent it acts as that one agent: it holds --scope on that agent and --sub-agent-scope on its sub-agents. The plaintext token is printed once on stderr — copy it now, it cannot be recovered.",
    )
    .requiredOption("--name <name>", "human-readable label")
    .requiredOption(
      "--scope <permission...>",
      "a permission the key holds, such as agents:read; repeatable",
    )
    .option("--agent <agent-id>", "make the key act as this one agent of yours")
    .option(
      "--sub-agent-scope <permission...>",
      "with --agent: a permission the key holds on that agent's sub-agents; repeatable",
    )
    .option(
      "--expires <iso>",
      "expiration timestamp in ISO 8601, e.g. 2026-12-31T00:00:00Z",
    )
    .option("--json", "emit the result as JSON (still warns on stderr)")
    .action(
      async (opts: {
        name: string;
        scope: string[];
        agent?: string;
        subAgentScope?: string[];
        expires?: string;
        json?: boolean;
      }) => {
        if (opts.subAgentScope && !opts.agent) {
          process.stderr.write(
            "error: --sub-agent-scope needs --agent: only a key that acts as an agent holds permissions on sub-agents\n",
          );
          process.exit(EXIT_INVALID_INPUT);
        }
        const scopes = parsePermissions("--scope", opts.scope);
        const subAgentScopes = parsePermissions(
          "--sub-agent-scope",
          opts.subAgentScope ?? [],
        );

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
            ...(opts.agent ? { agentId: opts.agent, subAgentScopes } : {}),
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
            process.stderr.write(`acts as: ${result.key.agentId ?? "you"}\n`);
            process.stderr.write(`scopes: ${result.key.scopes.join(", ")}\n`);
            if (result.key.agentId !== undefined)
              process.stderr.write(
                `sub-agent scopes: ${(result.key.subAgentScopes ?? []).join(", ") || "(none)"}\n`,
              );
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
