import { Command } from "commander";
import { EXIT_RUNTIME_FAILURE, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import {
  callingSession,
  NO_CALLING_SESSION,
} from "../../shared/calling-session.js";

/* UNIT_BOUNDARY_DESCRIPTION: `dam session current` prints the id of the Session the command runs in, read from the variables its harness sets, as `dam schedule create --in-session` reads it; --json also names the variable. It asks no server, so it says only what the harness told the command. */
export function buildSessionCurrentCommand(deps: {
  env: () => NodeJS.ProcessEnv;
}): Command {
  return new Command("current")
    .description(
      "Print the id of the Session this command runs in, from the variables its harness sets",
    )
    .option("--json", "emit the id and the variable it came from as JSON")
    .action((opts: { json?: boolean }) => {
      const found = callingSession(deps.env());
      if (!found) {
        process.stderr.write(
          `No Session id in this environment: ${NO_CALLING_SESSION}.\n`,
        );
        process.exit(EXIT_RUNTIME_FAILURE);
      }
      process.stdout.write(
        opts.json ? `${JSON.stringify(found)}\n` : `${found.sessionId}\n`,
      );
      process.exit(EXIT_SUCCESS);
    });
}
