import { TRPCError } from "@trpc/server";
import { getHTTPStatusCodeFromError } from "@trpc/server/http";
import type { Context, MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ApiVariables } from "../../../core/http-context.js";
import type { Decide } from "./enforcement.js";
import { runtimeCallNeeds } from "./runtime-calls.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The enforcement point for HTTP routes and file
 * proxies: each signed-in request gets `enforce`, which decides a permission
 * on a resource for the request's caller exactly as an API call is decided.
 * A read (GET, HEAD) is decided as a query, anything else as a change. A
 * denial ends the request with its HTTP status: 404 for "not found", 403
 * with the sentence of what is lacking otherwise.
 */
export function httpEnforcement(
  decide: Decide,
): MiddlewareHandler<{ Variables: ApiVariables }> {
  return async (c, next) => {
    c.set("enforce", async (permission, target) => {
      const read = c.req.method === "GET" || c.req.method === "HEAD";
      try {
        return await decide(c.get("caller"), permission, target, {
          path: c.req.path,
          type: read ? "query" : "mutation",
        });
      } catch (err) {
        if (err instanceof TRPCError) throw httpDenial(err);
        throw err;
      }
    });
    await next();
  };
}

function httpDenial(err: TRPCError): HTTPException {
  const status = getHTTPStatusCodeFromError(err);
  const error = err.code === "NOT_FOUND" ? "not found" : "forbidden";
  return new HTTPException(status as 403 | 404, {
    res: Response.json({ error, message: err.message }, { status }),
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: decides a call into an Agent's own runtime, a batch of its procedures included, before the request is passed on: every permission the call needs must be allowed on that Agent. False when a path is no procedure name, which the caller answers as not found. */
export async function enforceRuntimeCall(
  c: Context<{ Variables: ApiVariables }>,
  agentId: string,
  paths: readonly string[],
): Promise<boolean> {
  const needs = runtimeCallNeeds(paths);
  if (needs === null) return false;
  for (const permission of needs)
    await c.get("enforce")(permission, {
      on: "agent",
      agent: { kind: "agent", agentId },
    });
  return true;
}
