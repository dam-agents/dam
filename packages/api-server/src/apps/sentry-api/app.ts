import { createHash, timingSafeEqual } from "node:crypto";
import { serve } from "@hono/node-server";
import { Hono, type MiddlewareHandler } from "hono";

const digest = (value: string) => createHash("sha256").update(value).digest();

function serviceTokenOnly(token: string): MiddlewareHandler {
  const expected = digest(token);
  return async (c, next) => {
    const presented = /^Bearer (.+)$/.exec(
      c.req.header("Authorization") ?? "",
    )?.[1];
    if (
      presented === undefined ||
      !timingSafeEqual(digest(presented), expected)
    )
      return c.json({ error: "unauthorized" }, 401);
    c.header("Cache-Control", "no-store");
    await next();
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the in-cluster API through which Sentry reaches the api-server, at `/internal/sentry`. Every request carries the install's service token as a bearer, or is refused with 401.
 */
export function createSentryApi(deps: { token: string }): Hono {
  const app = new Hono();
  const routes = new Hono();
  routes.use("*", serviceTokenOnly(deps.token));
  app.route("/internal/sentry", routes);
  return app;
}

/* UNIT_BOUNDARY_DESCRIPTION: serves the Sentry API on a port of its own, which the chart publishes on the api-server's Service but no ingress routes to, so it is reachable in the cluster only. */
export function startSentryApi(deps: { port: number; token: string }): {
  close(cb?: () => void): unknown;
} {
  const app = createSentryApi(deps);
  return serve({ fetch: app.fetch, port: deps.port }, () => {
    process.stderr.write(
      `sentry api listening on http://localhost:${deps.port}\n`,
    );
  });
}
