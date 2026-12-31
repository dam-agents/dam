import { securityLog } from "../../../core/security-log.js";
import { auditPath } from "../../../core/audit-path.js";
import { readGatewayBody, type GatewayBody } from "../domain/check-body.js";
import {
  isClaudeCodeHost,
  readRestrictedModelRequest,
} from "../domain/restricted-model-call.js";
import {
  restrictedModelRefusal,
  type RestrictedModelRefusal,
  type RestrictedModelRefusalReason,
} from "../domain/restricted-model-refusal.js";

export type InHouseCheck =
  | { readonly kind: "in-house" }
  | { readonly kind: "outside"; readonly model: string }
  | { readonly kind: "unknown" };

export interface RestrictedProviderConnection {
  readonly name: string;
  inHouse(models: readonly string[]): Promise<InHouseCheck>;
}

export interface RestrictedModelPorts {
  isRestricted(agentId: string): Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: the provider Connection serving In-house Models that the request goes to: the agent's grant the gateway's address step names, or else any of the owner's such Connections whose own hosts hold the request's host, granted or not, so a key another Connection adds to that host is checked the same way. Null when the request goes to none. */
  providerConnection(
    agentId: string,
    request: { connectionId: string | null; host: string; ownerSub: string },
  ): Promise<RestrictedProviderConnection | null>;
}

export interface RestrictedModelGateInput {
  agentId: string;
  ownerSub: string;
  via: string | undefined;
  method: string;
  host: string;
  path: string;
  body: GatewayBody | undefined;
  connectionId: string | null;
}

export type RestrictedModelOutcome =
  | { readonly pass: true }
  | { readonly pass: false; readonly response: RestrictedModelRefusal };

export interface RestrictedModelGate {
  check(input: RestrictedModelGateInput): Promise<RestrictedModelOutcome>;
}

const PASS: RestrictedModelOutcome = { pass: true };

/**
 * UNIT_BOUNDARY_DESCRIPTION: the step of the ext_authz gate that keeps a
 * Restricted Agent on In-house Models. It refuses every request to
 * api.anthropic.com, which the agent's providers open past any rule. A
 * request to a provider that serves In-house Models passes only as a model
 * listing, or as a model call whose every model, fallbacks included, is
 * in-house and whose body asks for no other upstream and hands the provider no
 * address to load; a model the provider's
 * listing has not judged yet is refused, so the step fails closed. It runs
 * before the spend check, so a refused call is never booked. Every other
 * request of the agent, and every request of an agent that is not
 * restricted, goes on to the gate's other checks.
 */
export function createRestrictedModelGate(
  ports: RestrictedModelPorts,
): RestrictedModelGate {
  const refuse = (
    input: RestrictedModelGateInput,
    reason: RestrictedModelRefusalReason,
  ): RestrictedModelOutcome => {
    securityLog("warn", "egress.decision", {
      category: "egress",
      actor: input.ownerSub,
      actorKind: "agent",
      surface: "ext-authz",
      agentId: input.agentId,
      target: input.host,
      decision: "deny",
      reason: `restricted-${reason.kind}`,
      detail: {
        method: input.method,
        ...auditPath(input.path),
        basis: "restricted-model",
        via: input.via,
        ...("model" in reason ? { model: reason.model } : {}),
      },
    });
    return { pass: false, response: restrictedModelRefusal(reason) };
  };

  return {
    async check(input) {
      if (!(await ports.isRestricted(input.agentId))) return PASS;
      if (isClaudeCodeHost(input.host))
        return refuse(input, { kind: "claude-code-host" });
      const provider = await ports.providerConnection(input.agentId, {
        connectionId: input.connectionId,
        host: input.host,
        ownerSub: input.ownerSub,
      });
      if (provider === null) return PASS;
      const body = readGatewayBody(input.body);
      const request = readRestrictedModelRequest(
        input.path,
        body.kind === "text" ? body.text : null,
      );
      switch (request.kind) {
        case "listing":
          return PASS;
        case "refused-path":
          return refuse(input, {
            kind: "refused-path",
            path: input.path.split("?")[0] ?? "",
            provider: provider.name,
          });
        case "unreadable":
          return refuse(input, { kind: "unreadable" });
        case "rerouted":
          return refuse(input, {
            kind: "rerouted",
            key: request.key,
            provider: provider.name,
          });
        case "fetches":
          return refuse(input, {
            kind: "fetches",
            key: request.key,
            provider: provider.name,
          });
        case "call": {
          const verdict = await provider.inHouse(request.models);
          if (verdict.kind === "in-house") return PASS;
          return refuse(input, {
            kind:
              verdict.kind === "outside" ? "outside-model" : "unknown-model",
            model:
              verdict.kind === "outside" ? verdict.model : request.models[0]!,
            provider: provider.name,
          });
        }
      }
    },
  };
}
