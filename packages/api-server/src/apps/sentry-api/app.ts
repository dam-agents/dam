import { createHash, timingSafeEqual } from "node:crypto";
import { serve } from "@hono/node-server";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import {
  companyRulesWriteSchema,
  type CompanyPolicy,
  type CompanyRuleInput,
} from "api-server-api";
import type { ToolRuleTarget } from "../../modules/connections/compose.js";

/* UNIT_BOUNDARY_DESCRIPTION: the MCP Connections of Agents as the Sentry API reads them. `targets` answers null for an Agent the install does not hold. */
export interface SentryToolRules {
  targets(agentId: string): Promise<ToolRuleTarget[] | null>;
}

/* UNIT_BOUNDARY_DESCRIPTION: the company security policy as the Sentry API reads it and the rules it writes. `write` throws StaleCompanyPolicyVersion (`error.name`) for a version the policy does not hold. */
export interface SentryCompanyPolicy {
  read(): Promise<CompanyPolicy>;
  write(
    version: number,
    rules: readonly CompanyRuleInput[],
  ): Promise<{ version: number; written: number }>;
}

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
 * UNIT_BOUNDARY_DESCRIPTION: the in-cluster API through which Sentry reaches the api-server, at `/internal/sentry`. Every request carries the install's service token as a bearer, or is refused with 401. `GET /agents/:agentId/tool-rules` answers the Agent's MCP Connections, each with its MCP host and the operations of each of its tools that has them, or 404 for an Agent the install does not hold. `GET /company-policy` answers the company security policy an Operator wrote, `{ text, version, rulesVersion, rules }`, so Sentry splits each version once. `PUT /company-rules` takes `{ version, rules: [{ text, operations: [{ host, tool, operation }], agents, roles }] }`, the rules split from that version, data and never code, and replaces every company rule with them: 200 with what it wrote, 400 for a body it cannot take, and 409 (`stale-version`) when the policy no longer is at that version, so Sentry splits the newer one.
 */
export function createSentryApi(deps: {
  token: string;
  toolRules: SentryToolRules;
  companyPolicy: SentryCompanyPolicy;
}): Hono {
  const app = new Hono();
  const routes = new Hono();
  routes.use("*", serviceTokenOnly(deps.token));
  routes.get("/agents/:agentId/tool-rules", async (c) => {
    const agentId = c.req.param("agentId");
    const connections = await deps.toolRules.targets(agentId);
    if (connections === null)
      return c.json(
        { error: "not-found", message: "no such agent on this install" },
        404,
      );
    return c.json({ agentId, connections });
  });
  routes.get("/company-policy", async (c) => {
    const policy = await deps.companyPolicy.read();
    return c.json(policy);
  });
  routes.put("/company-rules", async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json(
        { error: "bad-request", message: "the body is not JSON" },
        400,
      );
    }
    const parsed = companyRulesWriteSchema.safeParse(raw);
    if (!parsed.success)
      return c.json(
        { error: "bad-request", message: z.prettifyError(parsed.error) },
        400,
      );
    try {
      return c.json(
        await deps.companyPolicy.write(parsed.data.version, parsed.data.rules),
      );
    } catch (err) {
      if (err instanceof Error && err.name === "StaleCompanyPolicyVersion")
        return c.json({ error: "stale-version", message: err.message }, 409);
      throw err;
    }
  });
  app.route("/internal/sentry", routes);
  return app;
}

/* UNIT_BOUNDARY_DESCRIPTION: serves the Sentry API on a port of its own, which the chart publishes on the api-server's Service but no ingress routes to, so it is reachable in the cluster only. */
export function startSentryApi(deps: {
  port: number;
  token: string;
  toolRules: SentryToolRules;
  companyPolicy: SentryCompanyPolicy;
}): {
  close(cb?: () => void): unknown;
} {
  const app = createSentryApi(deps);
  return serve({ fetch: app.fetch, port: deps.port }, () => {
    process.stderr.write(
      `sentry api listening on http://localhost:${deps.port}\n`,
    );
  });
}
