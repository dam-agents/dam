import type { StarterKitView } from "api-server-api";
import { trpcCall } from "../../shared/trpc/classify.js";
import {
  exitOnServiceError,
  serviceErrorDescription,
  type ErrorDescription,
} from "../../shared/trpc/print.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
} from "../../shared/exit-codes.js";
import type {
  AuthRequiredError,
  KitRefusedError,
  TransportError,
} from "../domain/errors.js";
import { findCatalogKit, kitLinkUrl, kitRefOf } from "../domain/kit-ref.js";

const REFUSALS = new Set([
  "BAD_REQUEST",
  "NOT_FOUND",
  "CONFLICT",
  "PRECONDITION_FAILED",
  "BAD_GATEWAY",
]);

export function refusable<T>(fn: () => Promise<T>) {
  return trpcCall(fn, (e, code): KitRefusedError | undefined =>
    code !== undefined && REFUSALS.has(code)
      ? {
          kind: "kit-refused",
          code,
          reason: e instanceof Error ? e.message : code,
        }
      : undefined,
  );
}

export function kitErrorDescription(
  error: KitRefusedError | TransportError | AuthRequiredError,
  host: string,
): ErrorDescription {
  if (error.kind !== "kit-refused") return serviceErrorDescription(error, host);
  return {
    stderr: `error: ${error.reason}\n`,
    exitCode:
      error.code === "BAD_REQUEST" ||
      error.code === "NOT_FOUND" ||
      error.code === "CONFLICT"
        ? EXIT_INVALID_INPUT
        : EXIT_RUNTIME_FAILURE,
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: a Kit Ref the user typed, resolved to the kit
 * the web app would open for it: a GitHub repository link is read as a
 * linked kit at its current commit, and anything else is a kit id, or
 * `<catalog>/<id>` when two catalogs share the id. A ref that names no kit
 * exits with an error that names it and points at `dam kit list`.
 */
export async function resolveKitOrExit(
  trpc: TrpcClient,
  ref: string,
  host: string,
): Promise<{ kit: StarterKitView; ref: string }> {
  const url = kitLinkUrl(ref);
  if (url !== null) {
    const linked = await refusable(() =>
      trpc.starterKits.inspect.query({ url }),
    );
    exitOnServiceError(linked, host, (error, h) =>
      error.kind === "kit-refused"
        ? {
            stderr: `error: no starter kit could be read from ${url}: ${error.reason}\n`,
            exitCode:
              error.code === "BAD_GATEWAY"
                ? EXIT_RUNTIME_FAILURE
                : EXIT_INVALID_INPUT,
          }
        : serviceErrorDescription(error, h),
    );
    return { kit: linked.value, ref: kitRefOf(linked.value, []) };
  }
  const listed = await trpcCall(() => trpc.starterKits.list.query());
  exitOnServiceError(listed, host);
  const found = findCatalogKit(listed.value, ref);
  exitOnServiceError(found, host, (error) => ({
    stderr:
      error.kind === "kit-ambiguous"
        ? `error: more than one catalog has a starter kit \`${ref}\`; name one of ${error.matches.join(", ")}\n`
        : `error: no starter kit \`${ref}\` on this server\nhint: run \`dam kit list\` to see the starter kits\n`,
    exitCode: EXIT_INVALID_INPUT,
  }));
  return { kit: found.value, ref: kitRefOf(found.value, listed.value) };
}
