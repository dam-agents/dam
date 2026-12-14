import { EXIT_INVALID_INPUT } from "../../shared/exit-codes.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: a schedule names a profile by name or id on the
 * command line, and the api-server takes an id the caller owns; an unknown one
 * is refused here, before anything is written.
 */
export async function profileOrExit(
  deps: { buildTrpc: (host: string) => TrpcClient },
  host: string,
  ref: string | undefined,
): Promise<string | null> {
  if (ref === undefined) return null;
  const profile =
    (await deps.buildTrpc(host).profiles.list.query()).find(
      (p) => p.id === ref || p.name === ref,
    ) ?? null;
  if (!profile) {
    process.stderr.write(`error: unknown profile: ${ref}\n`);
    process.exit(EXIT_INVALID_INPUT);
  }
  return profile.id;
}
