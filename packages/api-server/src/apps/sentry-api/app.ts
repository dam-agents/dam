import { createHash, timingSafeEqual } from "node:crypto";
import { serve } from "@hono/node-server";
import { TRPCError } from "@trpc/server";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import {
  agentPolicyRulesWriteSchema,
  companyRulesWriteSchema,
  type AgentPolicy,
  type AgentPolicyRuleInput,
  type CompanyPolicy,
  type CompanyRuleInput,
} from "api-server-api";
import type { DescriptionRulesWrite } from "../../modules/connections/infrastructure/connections-repository.js";
import type { DescriptionToolRule } from "../../modules/connections/infrastructure/tool-rule-rows.js";
import {
  MAX_DESCRIPTION_REASON_LENGTH,
  type ToolRuleTarget,
} from "../../modules/connections/services/connections-service.js";
import type { InfraAgent } from "../../modules/agents/infrastructure/agent-mappers.js";
import {
  MAX_TOOL_ACCESS_OVERRIDES,
  MAX_TOOL_NAME_LENGTH,
} from "../../modules/connections/domain/tool-access.js";

/* UNIT_BOUNDARY_DESCRIPTION: the tool rules of Agents, as the in-cluster Sentry API reads and writes them. `targets` answers null for an Agent the install does not hold. `write` throws a TRPCError: NOT_FOUND for an Agent or a Connection the Agent does not hold, PRECONDITION_FAILED for an Agent with Sentry off, BAD_REQUEST for rules the tool access cannot take. */
export interface SentryToolRules {
  targets(agentId: string): Promise<ToolRuleTarget[] | null>;
  write(
    agentId: string,
    connectionId: string,
    rules: readonly DescriptionToolRule[],
  ): Promise<DescriptionRulesWrite>;
}

/* UNIT_BOUNDARY_DESCRIPTION: the company security policy as the Sentry API reads it and the rules it writes. `write` throws StaleCompanyPolicyVersion (`error.name`) for a version the policy does not hold. */
export interface SentryCompanyPolicy {
  read(): Promise<CompanyPolicy>;
  write(
    version: number,
    rules: readonly CompanyRuleInput[],
  ): Promise<{ version: number; written: number }>;
}

/* UNIT_BOUNDARY_DESCRIPTION: the policies of Agents as the Sentry API reads them and the rules it writes. `read` answers "not-found" for an Agent the install does not hold and "sentry-off" for one with Sentry off. `write` throws (`error.name`) UnknownPolicyAgent for an Agent the install does not hold, InvalidAgentPolicyRules for an operation the Agent's MCP Connections do not have, and StaleAgentPolicyVersion for a version the Agent's policy does not hold. */
export interface SentryAgentPolicy {
  read(agentId: string): Promise<AgentPolicy | "not-found" | "sentry-off">;
  write(
    agentId: string,
    version: number,
    rules: readonly AgentPolicyRuleInput[],
  ): Promise<{ version: number; written: number }>;
}

/* UNIT_BOUNDARY_DESCRIPTION: every Agent, Sentry on or off, from whichever Agent store `agentStore.authority` puts in charge (the custom resources under `crd`, the control rows under `postgres` and `contract`), so Sentry's onboarding learns about Agents the same way under every setting. `list` throws when the store cannot be read; it never answers an empty list for a store it could not read. */
export interface SentryAgents {
  list(): Promise<readonly Pick<InfraAgent, "id" | "spec">[]>;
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

const rulesBodySchema = z.strictObject({
  rules: z
    .array(
      z.strictObject({
        tool: z.string().min(1).max(MAX_TOOL_NAME_LENGTH),
        operation: z.string().min(1).max(MAX_TOOL_NAME_LENGTH).nullable(),
        mode: z.enum(["allow", "ask_always", "ask_once", "block"]),
        reason: z.string().trim().min(1).max(MAX_DESCRIPTION_REASON_LENGTH),
      }),
    )
    .max(MAX_TOOL_ACCESS_OVERRIDES),
});

const STATUS_OF_CODE: Partial<Record<TRPCError["code"], 400 | 404 | 409>> = {
  BAD_REQUEST: 400,
  NOT_FOUND: 404,
  PRECONDITION_FAILED: 409,
};

const ERROR_OF_STATUS = {
  400: "bad-request",
  404: "not-found",
  409: "sentry-off",
} as const;

/**
 * UNIT_BOUNDARY_DESCRIPTION: the in-cluster API through which Sentry's onboarding fills in an Agent's tool rules from its description, at `/internal/sentry`. Every request carries the install's service token as a bearer, or is refused with 401. `GET /agents/:agentId/tool-rules` answers the Agent's MCP Connections, each with the Template it was made from, its host, its tools, their operations and the rules it stores with their origin, or 404 for an Agent the install does not hold. `PUT /agents/:agentId/connections/:connectionId/tool-rules` takes `{ rules: [{ tool, operation, mode, reason }] }`, one rule per tool or operation with the description's words as its reason, and writes them as rules from the description, through the same path as a person's save: 200 with what it wrote and the rules it skipped (one whose scope holds a rule a person set, and one looser than the rule a person set above it or than the Connection's tool mode), 400 for rules the tool access cannot take (the message says why), 404 for an Agent or a Connection the Agent does not hold, and 409 for an Agent whose owner has not turned Sentry on. `GET /company-policy` answers the company security policy an Operator wrote, `{ text, version, rulesVersion, rules }`, so Sentry splits each version once. `PUT /company-rules` takes `{ version, rules: [{ text, kind, operations: [{ host, tool, operation }], agents, roles }] }`, each rule a `grant` or a `restrict`, the rules split from that version, data and never code, and replaces every company rule with them: 200 with what it wrote, 400 for a body it cannot take, and 409 (`stale-version`) when the policy no longer is at that version, so Sentry splits the newer one. `GET /agents/:agentId/policy` answers the policy the Agent's owner wrote, `{ agentId, text, version, rulesVersion, rules }` (text "" and version 0 before any save), 404 for an Agent the install does not hold and 409 (`sentry-off`) for one with Sentry off. `PUT /agents/:agentId/policy-rules` takes `{ version, rules: [{ text, kind, operations: [{ host, tool, operation }], roles }] }`, the rules split from that version of the Agent's policy, scoped to that Agent, and replaces every rule of that Agent's policy with them: 200 with what it wrote, 400 for a body it cannot take or an operation the Agent's MCP Connections do not have, 404 for an Agent the install does not hold, and 409 (`stale-version`) when the Agent's policy no longer is at that version. `GET /agents` answers `{ agents: [...] }`: each Agent with Sentry on (`spec.sentry` true) as `{ id, name, description, sentry: true }`, with the Agent's id as its name when it has none and its description as stored. With `?include=sentry-off` it also lists each Agent with Sentry off as `{ id, sentry: false }` alone, so Sentry sees no detail of an Agent it does not govern and tells an Agent turned off from one deleted; without the flag it answers what an onboarder from before the flag reads. It reads them from the Agent store in charge, so Sentry's onboarding learns about Agents from that store and not from the Kubernetes API; a store it cannot read fails the request, never answering an empty list.
 */
export function createSentryApi(deps: {
  token: string;
  toolRules: SentryToolRules;
  companyPolicy: SentryCompanyPolicy;
  agentPolicy: SentryAgentPolicy;
  agents: SentryAgents;
}): Hono {
  const app = new Hono();
  const routes = new Hono();
  routes.use("*", serviceTokenOnly(deps.token));
  routes.get("/agents", async (c) => {
    const includeOff = c.req.query("include") === "sentry-off";
    const agents = (await deps.agents.list()).flatMap((agent) =>
      agent.spec.sentry === true
        ? [
            {
              id: agent.id,
              name: agent.spec.name || agent.id,
              description: agent.spec.description ?? "",
              sentry: true,
            },
          ]
        : includeOff
          ? [{ id: agent.id, sentry: false }]
          : [],
    );
    return c.json({ agents });
  });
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
  routes.put(
    "/agents/:agentId/connections/:connectionId/tool-rules",
    async (c) => {
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch {
        return c.json(
          { error: "bad-request", message: "the body is not JSON" },
          400,
        );
      }
      const parsed = rulesBodySchema.safeParse(raw);
      if (!parsed.success)
        return c.json(
          { error: "bad-request", message: z.prettifyError(parsed.error) },
          400,
        );
      try {
        const written = await deps.toolRules.write(
          c.req.param("agentId"),
          c.req.param("connectionId"),
          parsed.data.rules,
        );
        return c.json(written);
      } catch (err) {
        const status =
          err instanceof TRPCError ? STATUS_OF_CODE[err.code] : undefined;
        if (status === undefined) throw err;
        return c.json(
          {
            error: ERROR_OF_STATUS[status],
            message: err instanceof Error ? err.message : String(err),
          },
          status,
        );
      }
    },
  );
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
  routes.get("/agents/:agentId/policy", async (c) => {
    const agentId = c.req.param("agentId");
    const policy = await deps.agentPolicy.read(agentId);
    if (policy === "not-found")
      return c.json(
        { error: "not-found", message: "no such agent on this install" },
        404,
      );
    if (policy === "sentry-off")
      return c.json(
        {
          error: "sentry-off",
          message: "the agent's owner has not turned Sentry on",
        },
        409,
      );
    return c.json({
      agentId,
      text: policy.text,
      version: policy.version,
      rulesVersion: policy.rulesVersion,
      rules: policy.rules,
    });
  });
  routes.put("/agents/:agentId/policy-rules", async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json(
        { error: "bad-request", message: "the body is not JSON" },
        400,
      );
    }
    const parsed = agentPolicyRulesWriteSchema.safeParse(raw);
    if (!parsed.success)
      return c.json(
        { error: "bad-request", message: z.prettifyError(parsed.error) },
        400,
      );
    try {
      return c.json(
        await deps.agentPolicy.write(
          c.req.param("agentId"),
          parsed.data.version,
          parsed.data.rules,
        ),
      );
    } catch (err) {
      if (!(err instanceof Error)) throw err;
      if (err.name === "StaleAgentPolicyVersion")
        return c.json({ error: "stale-version", message: err.message }, 409);
      if (err.name === "InvalidAgentPolicyRules")
        return c.json({ error: "bad-request", message: err.message }, 400);
      if (err.name === "UnknownPolicyAgent")
        return c.json({ error: "not-found", message: err.message }, 404);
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
  agentPolicy: SentryAgentPolicy;
  agents: SentryAgents;
}): { close(cb?: () => void): unknown } {
  const app = createSentryApi(deps);
  return serve({ fetch: app.fetch, port: deps.port }, () => {
    process.stderr.write(
      `sentry api listening on http://localhost:${deps.port}\n`,
    );
  });
}
