import { Command } from "commander";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import type { BrowserOpener } from "../../auth/index.js";
import type { CompatService, ConfigService } from "../../cli/index.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
  EXIT_SUCCESS,
} from "../../shared/exit-codes.js";
import { pollUntil } from "../../shared/poll.js";
import { resolveActiveHost } from "../../shared/preflight.js";
import {
  resolveConnectionRef,
  unresolvedConnectionRef,
} from "../domain/connection-ref.js";
import { parentLabel, parentOf } from "../domain/github-parent.js";
import type { ConnectionService } from "../services/connection-service.js";

const POLL_INTERVAL_MS = 2000;
const DEFAULT_TIMEOUT_SECONDS = 300;

export function buildReauthCommand(deps: {
  compatService: CompatService;
  configService: ConfigService;
  createConnectionService: (host: string) => ConnectionService;
  browserOpener: BrowserOpener;
}): Command {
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
        const timeoutSeconds = parseTimeout(opts.timeout);
        if (timeoutSeconds === null) {
          process.stderr.write("error: --timeout must be a positive integer\n");
          process.exit(EXIT_INVALID_INPUT);
        }

        const host = await resolveActiveHost(deps, opts.server);
        const svc = deps.createConnectionService(host);

        const listed = await svc.list();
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

        const started = await svc.startOAuth(target.id);
        exitOnServiceError(started, host);
        const { authUrl, state } = started.value;

        const noBrowser = opts.browser === false;
        if (noBrowser) {
          process.stderr.write(`Open this URL to authorize:\n  ${authUrl}\n`);
        } else {
          const opened = await deps.browserOpener.open(authUrl);
          if (!opened.ok) {
            process.stderr.write(
              `Couldn't open a browser. Open this URL to authorize:\n  ${authUrl}\n`,
            );
          }
        }
        process.stderr.write("Waiting for authorization…\n");

        const landed = await pollUntil(
          async () => {
            await svc.finishOAuth(state);
            return svc.getConnection(target.id);
          },
          {
            timeoutSeconds,
            intervalMs: POLL_INTERVAL_MS,
            until: (res) =>
              res.ok && res.value
                ? res.value.connectedAt !== connectedAtBefore
                : false,
          },
        );
        if (!landed) {
          process.stderr.write(
            `error: couldn't confirm the re-authentication finished within ${timeoutSeconds}s; ` +
              "it may still complete — check `dam connection list`\n",
          );
          process.exit(EXIT_RUNTIME_FAILURE);
        }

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

function parseTimeout(raw: string | undefined): number | null {
  if (raw === undefined) return DEFAULT_TIMEOUT_SECONDS;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}
