import type { MiddlewareHandler } from "hono";
import {
  accountableUser,
  PRE_TERMS_PROCEDURES,
  type Authenticated,
  type StaleAcceptance,
  type TermsService,
} from "api-server-api";

const TRPC_PREFIX = "/api/trpc/";

export function isTermsOnlyTrpcCall(rawPathname: string): boolean {
  if (!rawPathname.startsWith(TRPC_PREFIX)) return false;
  let procs: string[];
  try {
    procs = decodeURIComponent(rawPathname.slice(TRPC_PREFIX.length)).split(
      ",",
    );
  } catch {
    return false;
  }
  return procs.length > 0 && procs.every((p) => PRE_TERMS_PROCEDURES.has(p));
}

export function createTermsGate(
  terms: TermsService,
): MiddlewareHandler<{ Variables: { caller: Authenticated } }> {
  return async (c, next) => {
    const caller = c.get("caller");
    if (!caller) return next();
    const accepted = await terms.isAccepted(accountableUser(caller.principal));
    if (accepted) return next();
    const current = terms.current();
    return c.json(
      {
        error: "terms_stale",
        currentVersion: current.version,
        currentHash: current.hash,
      } satisfies StaleAcceptance,
      412,
    );
  };
}
