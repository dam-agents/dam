import { Command } from "commander";
import { termsDocumentSchema, type TermsDocument } from "api-server-api";
import { err, ok, type Result } from "../../../result.js";
import type { TransportError } from "../../shared/errors.js";
import { EXIT_SUCCESS } from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";

export async function fetchTermsDocument(
  host: string,
): Promise<Result<TermsDocument, TransportError>> {
  const base = host.replace(/\/+$/, "");
  let res: Response;
  try {
    res = await fetch(`${base}/api/terms`);
  } catch (e) {
    return err({
      kind: "transport",
      reason: e instanceof Error ? e.message : "cannot reach server",
    });
  }
  if (!res.ok)
    return err({
      kind: "transport",
      reason: `GET /api/terms returned ${res.status}`,
    });
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return err({
      kind: "transport",
      reason: "malformed Terms of Use document from server",
    });
  }
  const parsed = termsDocumentSchema.safeParse(body);
  if (!parsed.success)
    return err({
      kind: "transport",
      reason: "malformed Terms of Use document from server",
    });
  return ok(parsed.data);
}

export function buildShowCommand(deps: TrpcCommandDeps): Command {
  return new Command("show")
    .description(
      "Print the current Terms of Use text, version, and your acceptance state",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit the raw Terms of Use document as JSON")
    .action(async (opts: { server?: string; json?: boolean }) => {
      const host = await resolveActiveHost(deps, opts.server);
      const [doc, latest] = await Promise.all([
        fetchTermsDocument(host),
        trpcCall(() => deps.buildTrpc(host).terms.latestAcceptance.query()),
      ]);
      exitOnServiceError(doc, host);
      exitOnServiceError(latest, host);

      if (opts.json) {
        return writeStdoutAndExit(
          `${JSON.stringify(doc.value)}\n`,
          EXIT_SUCCESS,
        );
      }

      const acceptState = !latest.value
        ? "Not accepted."
        : latest.value.version === doc.value.version
          ? `Accepted on ${new Date(latest.value.acceptedAt).toISOString()}.`
          : `You accepted version ${latest.value.version}; version ${doc.value.version} is current and not yet accepted.`;
      return writeStdoutAndExit(
        `Terms of Use — version ${doc.value.version}\n${acceptState}\n\n${doc.value.text}\n`,
        EXIT_SUCCESS,
      );
    });
}
