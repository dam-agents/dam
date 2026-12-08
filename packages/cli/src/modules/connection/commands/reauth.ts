import { Command } from "commander";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import type { BrowserOpener } from "../../auth/index.js";
import { EXIT_INVALID_INPUT, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import { parseTimeout } from "../../shared/parse-timeout.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import {
  resolveConnectionRef,
  unresolvedConnectionRef,
} from "../domain/connection-ref.js";
import { parentLabel, parentOf } from "../domain/github-parent.js";
import { authorizeConnectionOAuth } from "./secret-page.js";

const DEFAULT_TIMEOUT_SECONDS = 300;

export function buildReauthCommand(
  deps: TrpcCommandDeps & {
    browserOpener: BrowserOpener;
  },
): Command {
  return new Command("reauth")
    .description("Re-run login and consent for an existing OAuth connection")
    .argument(
      "<id-or-name>",
      "Connection id ('conn-…') or unique name (from `dam connection list`)",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit { ok, id, name } as JSON")
    .option("--no-browser", "print the authorize URL instead of opening it")
    .option(
      "--timeout <seconds>",
      "how long to wait for authorization",
      String(DEFAULT_TIMEOUT_SECONDS),
    )
    .addHelpText(
      "after",
      "\nRe-authentication keeps the connection's identity and every sandbox\n" +
        "grant; only its tokens are replaced. Use it when a connection shows\n" +
        "expired, or to re-consent after its template gained scopes.\n" +
        "A connection made from a GitHub sign-in signs in again for the sign-in,\n" +
        "which renews every connection made from it.\n" +
        "\nExamples:\n" +
        "  dam connection reauth github\n" +
        "  dam connection reauth conn-61cc7b9137b0 --no-browser\n" +
        "\nConnections that store their own secret take a new one instead:\n" +
        "  dam connection update <id-or-name>\n",
    )
    .action(
      async (
        ref: string,
        opts: {
          server?: string;
          json?: boolean;
          browser?: boolean;
          timeout?: string;
        },
      ) => {
        const json = opts.json ?? false;
        const timeoutSeconds = parseTimeout(
          opts.timeout,
          DEFAULT_TIMEOUT_SECONDS,
          { integer: true },
        );
        if (timeoutSeconds === null) {
          process.stderr.write("error: --timeout must be a positive integer\n");
          process.exit(EXIT_INVALID_INPUT);
        }

        const host = await resolveActiveHost(deps, opts.server);
        const trpc = deps.buildTrpc(host);

        const listed = await trpcCall(() => trpc.connections.list.query());
        exitOnServiceError(listed, host);
        const match = resolveConnectionRef(listed.value, ref);
        if (!match) {
          process.stderr.write(unresolvedConnectionRef(listed.value, ref));
          process.exit(EXIT_INVALID_INPUT);
        }
        const parent = parentOf(listed.value, match);
        if (match.authKind !== "oauth") {
          process.stderr.write(
            `error: '${match.name}' uses ${match.authKind} auth, which has no login flow\n`,
          );
          process.stderr.write(
            parent
              ? `hint: replace the key of the ${parentLabel(parent)} it was made from with \`dam connection update ${parent.id}\`\n`
              : `hint: replace its stored credential with \`dam connection update ${match.name}\`\n`,
          );
          process.exit(EXIT_INVALID_INPUT);
        }
        const target = parent ?? match;
        if (parent && !json) {
          process.stderr.write(
            `${match.name} was made from the ${parentLabel(parent)} ${parent.name} (${parent.id}); ` +
              "signing in again for it renews every connection made from it.\n",
          );
        }

        const connectedAtBefore = target.connectedAt;

        await authorizeConnectionOAuth({
          trpc,
          host,
          connectionId: target.id,
          browserOpener: deps.browserOpener,
          noBrowser: opts.browser === false,
          timeoutSeconds,
          until: (c) => c.connectedAt !== connectedAtBefore,
          actionLabel: "re-authentication",
        });

        if (json) {
          process.stdout.write(
            `${JSON.stringify({ ok: true, id: target.id, name: target.name })}\n`,
          );
        } else {
          process.stdout.write(
            `✓ Re-authenticated ${target.name} (${target.id}).\n`,
          );
        }
        process.exit(EXIT_SUCCESS);
      },
    );
}
