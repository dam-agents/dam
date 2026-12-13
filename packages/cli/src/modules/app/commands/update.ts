import { Command } from "commander";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { EXIT_INVALID_INPUT, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import { resolveActiveHost } from "../../shared/preflight.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { parseExpiry, parseIdleTimeout } from "../domain/durations.js";
import { parseReady } from "../domain/endpoints.js";
import {
  appByNameOrExit,
  owningAgentIdOrExit,
  type AppCommandDeps,
} from "./targets.js";

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function invalid(message: string): never {
  process.stderr.write(`error: ${message}\n`);
  process.exit(EXIT_INVALID_INPUT);
}

export function buildUpdateCommand(deps: AppCommandDeps): Command {
  return new Command("update")
    .description(
      "Change when an App is deleted, how long it may sit idle, or the paths that say it is ready",
    )
    .argument("<name>", "the App's name")
    .option(
      "--expires <when>",
      'when it is deleted: "48h", "7d", an ISO date-time, or "never" to publish it',
    )
    .option(
      "--idle-timeout <time>",
      'how long it may sit idle before it sleeps: "90m", "4h", or "never"',
    )
    .option(
      "--ready <endpoint=/path>",
      "the path that answers once an endpoint is ready; endpoint= removes it; repeatable",
      collect,
      [],
    )
    .option(
      "--agent <agent>",
      "the agent that owns it, by name or id; the agent this runs in otherwise",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit the App as JSON")
    .addHelpText(
      "after",
      "\nThe owner can change the expiry and the idle timeout too; the last change wins.\n" +
        "\nExamples:\n" +
        "  dam app update pr-42 --expires 7d\n" +
        "  dam app update docs --expires never --idle-timeout never\n" +
        "  dam app update pr-42 --ready app=/healthz\n",
    )
    .action(
      async (
        name: string,
        opts: {
          expires?: string;
          idleTimeout?: string;
          ready: string[];
          agent?: string;
          server?: string;
          json?: boolean;
        },
      ) => {
        const expires =
          opts.expires === undefined ? undefined : parseExpiry(opts.expires);
        if (expires && !expires.ok) invalid(expires.message);
        const idle =
          opts.idleTimeout === undefined
            ? undefined
            : parseIdleTimeout(opts.idleTimeout);
        if (idle && !idle.ok) invalid(idle.message);
        const ready: Record<string, string | null> = {};
        for (const value of opts.ready) {
          const parsed = parseReady(value);
          if (!parsed.ok) invalid(parsed.message);
          ready[parsed.value[0]] = parsed.value[1];
        }
        if (!expires && !idle && opts.ready.length === 0)
          invalid(
            "nothing to change: give --expires, --idle-timeout or --ready",
          );

        const host = await resolveActiveHost(deps, opts.server);
        const owningAgentId = await owningAgentIdOrExit(deps, host, opts.agent);
        const app = await appByNameOrExit(deps, host, owningAgentId, name);
        const result = await trpcCall(() =>
          deps.buildTrpc(host).apps.update.mutate({
            id: app.id,
            ...(expires ? { expiresAt: expires.value } : {}),
            ...(idle ? { idleTimeoutMin: idle.value } : {}),
            ...(opts.ready.length > 0 ? { ready } : {}),
          }),
        );
        exitOnServiceError(result, host);
        const updated = result.value;

        if (opts.json)
          return writeStdoutAndExit(
            `${JSON.stringify(updated)}\n`,
            EXIT_SUCCESS,
          );
        const lifetime =
          updated.expiresAt === "never"
            ? "published, kept until deleted"
            : `a Preview until ${updated.expiresAt}`;
        const sleeps =
          updated.idleTimeoutMin === "never"
            ? "kept awake"
            : updated.idleTimeoutMin === null
              ? "its machine is gone"
              : `sleeps after ${String(updated.idleTimeoutMin)} idle minutes`;
        return writeStdoutAndExit(
          `✓ Updated App ${updated.name}: ${lifetime}, ${sleeps}.\n`,
          EXIT_SUCCESS,
        );
      },
    );
}
