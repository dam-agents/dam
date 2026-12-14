import { errorMessage } from "../../shared/error-message.js";

export type { TransportError, AuthRequiredError } from "../../shared/errors.js";

export interface AgentNotReachableError {
  kind: "agent-not-reachable";
  reason: string;
}

export interface PrivateSourceNeedsAgentError {
  kind: "private-source-needs-agent";
}

export interface SourceNeedsConnectionError {
  kind: "source-needs-connection";
  message: string;
  cta?: string;
}

export interface SourceAlreadyExistsError {
  kind: "source-exists";
}

export interface SourceNotFoundError {
  kind: "source-not-found";
}

export interface PublishNeedsConnectionError {
  kind: "publish-needs-connection";
  message: string;
  cta?: string;
}

export interface PublishFailedError {
  kind: "publish-failed";
  message: string;
}

export function mapWakeError(
  e: unknown,
  code: string | undefined,
): AgentNotReachableError | undefined {
  if (code === "PRECONDITION_FAILED" || code === "INTERNAL_SERVER_ERROR") {
    return {
      kind: "agent-not-reachable",
      reason: errorMessage(e),
    };
  }
  return undefined;
}

export function mapPublishError(
  e: unknown,
  code: string | undefined,
):
  | AgentNotReachableError
  | PublishNeedsConnectionError
  | PublishFailedError
  | undefined {
  const msg = errorMessage(e);

  const cta = msg.match(/platform-cta:(\S+)/)?.[1];
  if (cta !== undefined) {
    return {
      kind: "publish-needs-connection",
      message: msg.replace(/\nplatform-cta:\S+/, "").trim(),
      cta,
    };
  }

  if (
    code === "PRECONDITION_FAILED" ||
    (code === "INTERNAL_SERVER_ERROR" && /could not be made ready/.test(msg))
  ) {
    return { kind: "agent-not-reachable", reason: msg };
  }

  if (code !== undefined) {
    return { kind: "publish-failed", message: msg };
  }

  return undefined;
}
