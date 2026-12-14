import { z } from "zod";
import type {
  DataCheckQuery,
  DataCheckVerdict,
} from "../../approvals/services/tool-access-gate.js";

export const DATA_CHECK_PATH = "/v1/data-check";

const MAX_POLICY_SENTENCES = 20;
const MAX_TEXT = 1_000;

const answerSchema = z.discriminatedUnion("verdict", [
  z.object({ verdict: z.literal("allow") }),
  z.object({
    verdict: z.literal("deny"),
    policy: z
      .array(z.string().min(1).max(MAX_TEXT))
      .min(1)
      .max(MAX_POLICY_SENTENCES),
    carries: z.string().min(1).max(MAX_TEXT),
  }),
  z.object({
    verdict: z.literal("undecided"),
    reason: z.string().max(MAX_TEXT).optional(),
  }),
]);

/* UNIT_BOUNDARY_DESCRIPTION: the data check's read of an Agent's name, for a request the gate decided with Sentry on. Whether the Agent has Sentry on is not read again here: the gate's one answer for the request decides. A read that fails throws, and the gate refuses the call. */
export function sentryAgentOf(deps: {
  agent(agentId: string): Promise<{
    readonly name: string;
    readonly spec: { name?: string };
  } | null>;
}): (agentId: string) => Promise<{ readonly name: string }> {
  return async (agentId) => {
    const agent = await deps.agent(agentId);
    return { name: agent?.spec.name ?? agent?.name ?? agentId };
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: Sentry's data check over HTTP: one POST of a tool call's question to the check's address (Helm `apiServer.sentry.dataCheck`), with the install's data check token as a bearer, answered with the verdict. Every failure is an undecided verdict, never an allow: no token, the check unreachable, no answer within the timeout, an error status, a redirect, or an answer that is not a verdict. A redirect is never followed, so the question goes to the check's own address only and only that address answers. The timeout covers the check's own wait for its verdict. */
export function createSentryDataCheck(opts: {
  url: string;
  token: string | undefined;
  timeoutMs: number;
}): { check(query: DataCheckQuery): Promise<DataCheckVerdict> } {
  const endpoint = new URL(DATA_CHECK_PATH, opts.url).toString();
  const undecided = (reason: string): DataCheckVerdict => ({
    kind: "undecided",
    reason,
  });
  return {
    async check(query) {
      if (!opts.token) return undecided("the install has no data check token");
      let response: Response;
      try {
        response = await fetch(endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${opts.token}`,
          },
          body: JSON.stringify(query),
          redirect: "error",
          signal: AbortSignal.timeout(opts.timeoutMs),
        });
      } catch (error) {
        return undecided(
          `the data check could not be reached or did not answer in time: ${error instanceof Error ? error.name : String(error)}`,
        );
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        return undecided(
          `the data check answered ${response.status} with no readable verdict`,
        );
      }
      if (!response.ok)
        return undecided(`the data check answered ${response.status}`);
      const answer = answerSchema.safeParse(body);
      if (!answer.success)
        return undecided(
          "the data check answered something that is not a verdict",
        );
      switch (answer.data.verdict) {
        case "allow":
          return { kind: "allow" };
        case "deny":
          return {
            kind: "deny",
            policy: answer.data.policy,
            carries: answer.data.carries,
          };
        case "undecided":
          return undecided(
            `the data check gave no verdict${answer.data.reason ? `: ${answer.data.reason}` : ""}`,
          );
      }
    },
  };
}
