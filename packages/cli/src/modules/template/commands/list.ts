import { Command } from "commander";
import { z } from "zod";
import { err, ok, type Result } from "../../../result.js";
import type { AuthRequiredError, TransportError } from "../../shared/errors.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";
import { renderTable, truncate } from "../../shared/render-table.js";
import { EXIT_SUCCESS } from "../../shared/exit-codes.js";

const DESCRIPTION_MAX = 60;

export interface Template {
  id: string;
  name: string;
  image: string;
  description?: string;
}

const TemplateListSchema = z.array(
  z.object({
    id: z.string(),
    name: z.string(),
    image: z.string(),
    description: z.string().optional(),
  }),
);

export async function listTemplates(
  trpc: TrpcClient,
): Promise<Result<readonly Template[], TransportError | AuthRequiredError>> {
  const result = await trpcCall(() => trpc.templates.list.query());
  if (!result.ok) return result;
  const parsed = TemplateListSchema.safeParse(result.value);
  if (!parsed.success)
    return err({
      kind: "transport",
      reason: `unexpected templates response: ${parsed.error.message}`,
    });
  return ok(parsed.data);
}

export function buildListCommand(deps: TrpcCommandDeps): Command {
  return new Command("list")
    .description("List agent templates available on the active host")
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit raw JSON instead of the default table")
    .addHelpText(
      "after",
      "\nExamples:\n  dam template list\n  dam template list --json | jq '.[].id'\n",
    )
    .action(async (opts: { server?: string; json?: boolean }) => {
      const host = await resolveActiveHost(deps, opts.server);

      const result = await listTemplates(deps.buildTrpc(host));
      exitOnServiceError(result, host);

      if (opts.json) {
        return writeStdoutAndExit(
          `${JSON.stringify(result.value)}\n`,
          EXIT_SUCCESS,
        );
      }

      if (result.value.length === 0) {
        process.stderr.write(
          "No templates.\nhint: ask your operator to add one to the cluster\n",
        );
        process.exit(EXIT_SUCCESS);
      }

      const sorted = [...result.value].sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      return writeStdoutAndExit(
        renderTable([
          ["NAME", "ID", "DESCRIPTION"],
          ...sorted.map((t) => [
            t.name,
            t.id,
            truncate(t.description ?? "", DESCRIPTION_MAX),
          ]),
        ]),
        EXIT_SUCCESS,
      );
    });
}
