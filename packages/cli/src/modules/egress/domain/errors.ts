import { errorMessage } from "../../shared/error-message.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";

export type { TransportError, AuthRequiredError } from "../../shared/errors.js";

export interface RuleNotFoundError {
  kind: "rule-not-found";
  id: string;
}

export function mapRuleNotFound(
  id: string,
): (e: unknown, code: string | undefined) => RuleNotFoundError | undefined {
  return (e, code) =>
    code === "NOT_FOUND" && /egress rule not found/i.test(errorMessage(e))
      ? { kind: "rule-not-found", id }
      : undefined;
}

export function getEgressRule(trpc: TrpcClient, id: string) {
  return trpcCall(
    () => trpc.egressRules.get.query({ id }),
    mapRuleNotFound(id),
  );
}
