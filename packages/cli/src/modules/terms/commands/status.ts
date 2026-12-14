import { Command } from "commander";
import {
  EXIT_SUCCESS,
  EXIT_TERMS_NOT_ACCEPTED,
} from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";

export function buildStatusCommand(deps: TrpcCommandDeps): Command {
  return new Command("status")
    .description(
      "Check whether you've accepted the current Terms of Use — no text dump; exits non-zero when not accepted, so it works as a CI gate",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit the acceptance state as JSON")
    .action(async (opts: { server?: string; json?: boolean }) => {
      const host = await resolveActiveHost(deps, opts.server);
      const trpc = deps.buildTrpc(host);
      const [current, latest] = await Promise.all([
        trpcCall(() => trpc.terms.current.query()),
        trpcCall(() => trpc.terms.latestAcceptance.query()),
      ]);
      exitOnServiceError(current, host);
      exitOnServiceError(latest, host);

      const acceptedVersion = latest.value?.version ?? null;
      const accepted = acceptedVersion === current.value.version;
      const exitCode = accepted ? EXIT_SUCCESS : EXIT_TERMS_NOT_ACCEPTED;

      if (opts.json) {
        return writeStdoutAndExit(
          `${JSON.stringify({ currentVersion: current.value.version, acceptedVersion, accepted })}\n`,
          exitCode,
        );
      }

      const line = accepted
        ? `Terms of Use ${current.value.version}: accepted.`
        : acceptedVersion
          ? `Terms of Use ${current.value.version}: NOT accepted (you accepted ${acceptedVersion}).`
          : `Terms of Use ${current.value.version}: NOT accepted (no acceptance on record).`;
      return writeStdoutAndExit(`${line}\n`, exitCode);
    });
}
