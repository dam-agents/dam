import {
  agentPageUrl,
  jsonRpcErrorDetails,
  saysProviderUnavailable,
} from "api-server-api";

import {
  AcpModelCallFailedError,
  AcpModelRefusedError,
  AcpTurnAbandonedError,
  harnessModelRefusal,
  providerListingRefusal,
  refusedForNoModel,
} from "../../../core/acp-client.js";
import { agentSessionUrl } from "./agent-footer.js";
import { PROVIDER_UNAVAILABLE_TURN_REASON } from "../../../events.js";
import { isNoDefaultModelError } from "../../harness-config/index.js";
import {
  isAgentStoppedError,
  isAgentWakeTimeoutError,
  wakeFailureReasonToken,
} from "../../agents/index.js";
import { wakeFailureUserCopy } from "./wake-failure-copy.js";
import { spendRefusalIn, type SpendHoldReason } from "../../spend/index.js";

export type TurnFailure =
  | {
      kind: "plain";
      reason: string;
      copy: (ctx: {
        uiBaseUrl: string;
        agentId: string;
        threads: boolean;
        /* UNIT_BOUNDARY_DESCRIPTION: set for a Restricted Agent. The words of
         * an error come from the Agent's own machine, so the notice leaves
         * them out and points at the session, which shows them inside the
         * platform. */
        withoutErrorText?: boolean;
      }) => string;
    }
  | {
      kind: "spend";
      reason: "spend-limit" | "spend-ceiling";
      block: SpendHoldReason;
    }
  | {
      kind: "provider-unavailable";
      reason: typeof PROVIDER_UNAVAILABLE_TURN_REASON;
    };

export function classifyTurnFailure(err: unknown): TurnFailure {
  if (isAgentWakeTimeoutError(err))
    return {
      kind: "plain",
      reason: wakeFailureReasonToken(err.failure),
      copy: () => wakeFailureUserCopy(err.failure),
    };
  if (err instanceof AcpTurnAbandonedError)
    return {
      kind: "plain",
      reason: turnFailureReasonToken(err),
      copy: () => turnFailureUserCopy(err),
    };
  if (err instanceof AcpModelRefusedError)
    return {
      kind: "plain",
      reason: "model-refused",
      copy: ({ uiBaseUrl, agentId, threads }) =>
        modelRefusedUserCopy(agentPageUrl(uiBaseUrl, agentId, "providers"), {
          threads,
        }),
    };
  const spend = spendRefusalIn(errorText(err));
  if (spend !== null)
    return {
      kind: "spend",
      reason: spend === "ceiling" ? "spend-ceiling" : "spend-limit",
      block: spend,
    };
  if (isAgentStoppedError(err))
    return {
      kind: "plain",
      reason: "agent-stopped",
      copy: () =>
        err.disabled
          ? "This agent is disabled, so it can't reply right now. Its owner can enable it again."
          : "This agent is stopped right now — try again in a moment.",
    };
  /* UNIT_BOUNDARY_DESCRIPTION: the runtime refuses a turn for lack of a model only when no provider the agent holds serves it, so its refusal reads as the api-server's own no-provider failure. */
  if (isNoDefaultModelError(err) || refusedForNoModel(err)) {
    const pending = isNoDefaultModelError(err) && err.pending;
    return {
      kind: "plain",
      reason: "no-default-model",
      copy: ({ uiBaseUrl, agentId }) =>
        noDefaultModelUserCopy(pending, uiBaseUrl, agentId),
    };
  }
  if (saysProviderUnavailable(errorText(err)))
    return {
      kind: "provider-unavailable",
      reason: PROVIDER_UNAVAILABLE_TURN_REASON,
    };
  const harnessRefusal = harnessModelRefusal(err);
  if (harnessRefusal !== null)
    return {
      kind: "plain",
      reason: "model-refused-by-harness",
      copy: ({ uiBaseUrl, agentId, withoutErrorText }) =>
        harnessRefusedModelUserCopy(
          withoutErrorText ? "" : harnessRefusal,
          agentPageUrl(uiBaseUrl, agentId, "providers"),
        ),
    };
  const listingRefusal = providerListingRefusal(err);
  if (listingRefusal !== null)
    return {
      kind: "plain",
      reason: "provider-listing-failed",
      copy: ({ uiBaseUrl, agentId, withoutErrorText }) =>
        withoutErrorText
          ? `The agent's model provider did not list its models, so the agent couldn't answer this message. The error is on the agent's page: ${agentPageUrl(uiBaseUrl, agentId, "providers")}`
          : listingRefusal,
    };
  if (err instanceof AcpModelCallFailedError)
    return {
      kind: "plain",
      reason:
        err.failure === "rejected"
          ? "model-call-rejected"
          : "model-call-failed",
      copy: ({ uiBaseUrl, agentId, withoutErrorText }) =>
        modelCallFailedUserCopy(err, {
          withoutErrorText: withoutErrorText === true,
          providersUrl: agentPageUrl(uiBaseUrl, agentId, "providers"),
          sessionUrl: agentSessionUrl(uiBaseUrl, agentId, err.sessionId),
        }),
    };
  return {
    kind: "plain",
    reason: "acp-error",
    copy: () => "Something went wrong while relaying this message — try again.",
  };
}

function errorText(err: unknown): string {
  if (err === null || typeof err !== "object") return String(err);
  const { message, data } = err as { message?: unknown; data?: unknown };
  return [
    message,
    jsonRpcErrorDetails(data),
    ...(err instanceof AcpModelCallFailedError ? [errorText(err.cause)] : []),
  ]
    .filter((part) => typeof part === "string")
    .join(" ");
}

function turnFailureUserCopy(err: AcpTurnAbandonedError): string {
  switch (err.abandonCause) {
    case "connection-lost":
      return (
        "I lost contact with the agent while it was working. It may still " +
        "finish — if its answer doesn't appear here, mention it again: its " +
        "progress is saved and it will pick up where it left off."
      );
    case "stalled":
      return (
        "The agent went quiet partway through and didn't finish. Mention it " +
        "again to have it pick up where it left off — its progress is saved."
      );
  }
}

function turnFailureReasonToken(err: AcpTurnAbandonedError): string {
  switch (err.abandonCause) {
    case "connection-lost":
      return "relay-lost";
    case "stalled":
      return "turn-stalled";
  }
}

function modelRefusedUserCopy(
  providersUrl: string,
  { threads }: { threads: boolean },
): string {
  const refused =
    "The model refused this message, so the agent couldn't answer it.";
  const switchModel = `ask the agent's owner to switch it to another model at ${providersUrl}`;
  return threads
    ? `${refused} Rephrase it in a new thread — this thread keeps the refused message, so asking here again is refused too — or ${switchModel}`
    : `${refused} Try rephrasing it, or ${switchModel}`;
}

function harnessRefusedModelUserCopy(
  harnessText: string,
  providersUrl: string,
): string {
  const said =
    harnessText.trim() === ""
      ? ""
      : ` The error was: “${quoted(harnessText.trim())}”.`;
  return (
    "The agent can't run on its model — the model is not available, or its provider refused the key — so it couldn't answer this message." +
    `${said} Trying again won't help until it is fixed: ask the agent's owner to pick another model or check its model provider at ${providersUrl}`
  );
}

const quoted = (text: string): string =>
  text.replace(/</g, "‹").replace(/>/g, "›");

function modelCallFailedUserCopy(
  err: AcpModelCallFailedError,
  links: {
    providersUrl: string;
    sessionUrl: string;
    withoutErrorText: boolean;
  },
): string {
  const failed =
    err.failure === "rejected"
      ? "The agent's model call was refused, so it couldn't answer this message."
      : "The agent's model call failed, so it couldn't answer this message.";
  const said =
    err.providerText === null || links.withoutErrorText
      ? ""
      : ` The error was: “${quoted(err.providerText)}”.`;
  const next =
    err.failure === "rejected"
      ? `Try again in a moment. If it fails again, ask the agent's owner to check its model provider — its key, its quota and its access to the model — at ${links.providersUrl}`
      : `Try again in a moment. If it keeps failing, ask the agent's owner to check its model provider at ${links.providersUrl}`;
  return `${failed}${said} ${next}\nThe session, with the error: ${links.sessionUrl}`;
}

function noDefaultModelUserCopy(
  pending: boolean,
  uiBaseUrl: string,
  agentId: string,
): string {
  if (pending)
    return "This agent is still setting up its model provider. Try again in a minute.";
  return `This agent has no model provider it can run on, so it can't answer here yet. Its owner can connect a model provider at ${agentPageUrl(uiBaseUrl, agentId, "providers")}`;
}
