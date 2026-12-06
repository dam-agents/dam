import { z } from "zod";
import type { OpaClient } from "./opa-client.js";

export const TOOL_ACCESS_DATA_PATH = "tool_access";
export const TOOL_ACCESS_DECISION_PATH = "dam/tool_access/decision";

const answerSchema = z.object({
  verdict: z.enum(["allow", "deny"]),
  answered_by: z.string(),
  answered_at: z.string(),
});

const policyRefusalSchema = z.object({
  text: z.string(),
  person: z.string().nullable(),
  roles: z.array(z.string()),
});

const decisionSchema = z.object({
  verdict: z.enum(["allow", "ask", "deny"]),
  reason: z.string(),
  rules: z.array(
    z.looseObject({
      connection: z.string(),
      operation: z.string().optional(),
      remember: z.array(z.string()).optional(),
      answer: answerSchema.optional(),
      company: policyRefusalSchema.optional(),
      agent_policy: policyRefusalSchema.optional(),
      set_from: z
        .object({
          origin: z.enum(["description", "user", "migrated"]),
          reason: z.string().nullable(),
          by: z.string().nullable(),
        })
        .optional(),
    }),
  ),
  version: z.number(),
});

interface PolicyRefusal {
  readonly text: string;
  readonly person: string | null;
  readonly roles: readonly string[];
}

type Decision =
  | {
      readonly kind: "decided";
      readonly verdict: "allow" | "ask" | "deny";
      readonly reason: string;
      readonly connections: readonly string[];
      readonly operation?: string;
      readonly remember: readonly string[];
      readonly answer?: {
        readonly verdict: "allow" | "deny";
        readonly answeredBy: string;
        readonly answeredAt: string;
      };
      readonly company?: PolicyRefusal;
      readonly agentPolicy?: PolicyRefusal;
      readonly setFrom?: {
        readonly origin: "description" | "user" | "migrated";
        readonly reason: string | null;
        readonly by: string | null;
      };
      readonly version: number;
    }
  | { readonly kind: "undecided"; readonly reason: string };

/* UNIT_BOUNDARY_DESCRIPTION: asks the OPA sidecar's tool-access policy for the decision on one tool call, and fails closed. A decision names the operation of the call that decided it, when a rule of one operation did. A decision names the ask once rules whose answer is to be remembered (every deciding rule's, each once) and the remembered answer the deciding rule followed, if any, and where the deciding rule came from (the Agent's description and its words, or a person's setting), or the restrict of the company security policy or of the Agent's own policy that refused it, with its sentence and the person who does not meet it. A sidecar that cannot be reached, an answer that is not a decision (no data at all gives none), and a decision made from a data version older than the last change this process made are each undecided, which the gate refuses. The version required is read before the question is sent. An answer from missing or old data, or a deny that names no rule, as the policy gives on data that does not hold the Agent's grant, also asks the sync to refill the sidecar. */
export function createOpaToolDecisions(deps: {
  opa: OpaClient;
  requiredVersion: () => number;
  refill: () => void;
}): { decide(query: object): Promise<Decision> } {
  return {
    async decide(query) {
      const required = deps.requiredVersion();
      let answer: unknown;
      try {
        answer = await deps.opa.evaluate(TOOL_ACCESS_DECISION_PATH, query);
      } catch (err) {
        return {
          kind: "undecided",
          reason: `the tool-access policy could not be reached: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      const parsed = decisionSchema.safeParse(answer);
      if (!parsed.success) {
        deps.refill();
        return {
          kind: "undecided",
          reason: "the tool-access policy gave no decision",
        };
      }
      const decision = parsed.data;
      if (decision.version < required) {
        deps.refill();
        return {
          kind: "undecided",
          reason: `the tool-access policy decided from data version ${decision.version}, older than ${required}`,
        };
      }
      if (decision.rules.length === 0) deps.refill();
      const operation = decision.rules[0]?.operation;
      const remembered = decision.rules[0]?.answer;
      const company = decision.rules[0]?.company;
      const agentPolicy = decision.rules[0]?.agent_policy;
      const setFrom = decision.rules[0]?.set_from;
      return {
        kind: "decided",
        verdict: decision.verdict,
        reason: decision.reason,
        connections: decision.rules.map((rule) => rule.connection),
        ...(operation !== undefined ? { operation } : {}),
        remember: [
          ...new Set(decision.rules.flatMap((rule) => rule.remember ?? [])),
        ],
        ...(remembered
          ? {
              answer: {
                verdict: remembered.verdict,
                answeredBy: remembered.answered_by,
                answeredAt: remembered.answered_at,
              },
            }
          : {}),
        ...(company ? { company } : {}),
        ...(agentPolicy ? { agentPolicy } : {}),
        ...(setFrom ? { setFrom } : {}),
        version: decision.version,
      };
    },
  };
}
