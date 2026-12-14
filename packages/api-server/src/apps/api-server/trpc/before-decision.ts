import { TRPCError } from "@trpc/server";
import type { ApiContext } from "api-server-api";

/* UNIT_BOUNDARY_DESCRIPTION: what a request's context holds before its access decision: who calls, the enforcement point, the terms every call is admitted by, the assistant's provisioning for a person signed in, and the install's switches. None of them reads or changes anything of an account. */
export type BeforeDecision = Pick<
  ApiContext,
  | "caller"
  | "enforce"
  | "terms"
  | "provisionAssistant"
  | "e2eEnabled"
  | "featureModes"
  | "telemetryBackend"
>;

/**
 * UNIT_BOUNDARY_DESCRIPTION: The context a request starts with. Any service
 * asked of it before the enforcement point has decided throws, so a
 * procedure, a middleware or a socket handler that forgot its declaration
 * fails on its first use of a service and never runs with access nobody
 * decided. The services exist only in the context the decision returns.
 */
export function contextBeforeDecision(fields: BeforeDecision): ApiContext {
  return new Proxy(fields, {
    get(target, key, receiver) {
      if (typeof key === "symbol" || key === "then")
        return Reflect.get(target, key, receiver);
      if (Object.hasOwn(target, key))
        return target[key as keyof BeforeDecision];
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: `"${key}" was used before the request's access was decided`,
      });
    },
  }) as unknown as ApiContext;
}
