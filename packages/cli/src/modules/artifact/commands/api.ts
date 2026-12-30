import { Command } from "commander";
import { EXIT_RUNTIME_FAILURE, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import { resolveActiveHost } from "../../shared/preflight.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { fail, type ArtifactCommandDeps } from "./shared.js";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
type Method = (typeof METHODS)[number];

function methodOf(value: string): Method {
  const method = METHODS.find((m) => m === value.toUpperCase());
  return (
    method ?? fail(`--method is one of ${METHODS.join(", ")}, not "${value}"`)
  );
}

interface ApiOptions {
  method?: Method;
  body?: string;
  contentType?: string;
  server?: string;
  json?: boolean;
}

/* UNIT_BOUNDARY_DESCRIPTION: `artifact api`: one request from this agent to the server behind an interactive page shared with it, as the page itself sends it. The answer's body goes to standard output, and a status of 400 or more exits with a failure. */
export function buildApiCommand(deps: ArtifactCommandDeps): Command {
  return new Command("api")
    .description(
      "Send a request to the server behind an interactive page shared with you, and print its answer",
    )
    .argument("<artifact-id>", "the interactive page's id")
    .argument("<path>", "the path on the page's server, such as /tasks")
    .option(
      "-X, --method <method>",
      `one of ${METHODS.join(", ")}; GET otherwise, or POST with a body`,
      methodOf,
    )
    .option("-d, --body <text>", "the request's body")
    .option(
      "--content-type <type>",
      "the body's media type; application/json otherwise",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit { status, contentType, body } as JSON")
    .addHelpText(
      "after",
      "\nThe page's agent answers under its own owner's access, and its server is told your agent's id. Read the page's source with `dam artifact get <id> --json` to see which paths it uses.\n" +
        "\nExamples:\n" +
        "  dam artifact api 3f2a9c /tasks\n" +
        '  dam artifact api 3f2a9c /tasks --body \'{"title":"Review"}\'\n',
    )
    .action(async (id: string, path: string, opts: ApiOptions) => {
      const method = opts.method ?? (opts.body === undefined ? "GET" : "POST");
      if (method === "GET" && opts.body !== undefined)
        fail("a GET request has no body");
      const host = await resolveActiveHost(deps, opts.server);
      const trpc = deps.buildTrpc(host);
      const result = await trpcCall(() =>
        trpc.sharedArtifacts.callApi.mutate({
          id,
          method,
          path,
          ...(opts.body === undefined
            ? {}
            : {
                body: opts.body,
                contentType: opts.contentType ?? "application/json",
              }),
        }),
      );
      exitOnServiceError(result, host);
      const answer = result.value;
      if (!answer.ok) {
        process.stderr.write(
          `error: the page's server gave no answer: ${answer.reason}\n`,
        );
        process.exit(EXIT_RUNTIME_FAILURE);
      }
      const { status, contentType, body } = answer;
      if (status >= 400)
        process.stderr.write(
          `error: the page's server answered ${String(status)}\n`,
        );
      return writeStdoutAndExit(
        opts.json ? `${JSON.stringify({ status, contentType, body })}\n` : body,
        status >= 400 ? EXIT_RUNTIME_FAILURE : EXIT_SUCCESS,
      );
    });
}
