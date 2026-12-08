import { TRPCClientError } from "@trpc/client";
import { err, ok, type Result } from "../../../result.js";
import type { AuthRequiredError, TransportError } from "../errors.js";
import {
  AgentUnavailableAtTransportError,
  AuthRequiredAtTransportError,
  ForbiddenAtTransportError,
  HostMovedAtTransportError,
  NonJsonAnswerAtTransportError,
  RedirectRefusedAtTransportError,
  TermsStaleAtTransportError,
} from "./trpc-client.js";

export function trpcErrorCode(e: unknown): string | undefined {
  return (e as { data?: { code?: string } } | null | undefined)?.data?.code;
}

export function classifyTrpcError(
  e: unknown,
): Result<never, TransportError | AuthRequiredError> {
  let cursor: unknown = e;
  for (let depth = 0; cursor && depth < 8; depth++) {
    if (cursor instanceof TermsStaleAtTransportError) throw cursor;
    if (cursor instanceof ForbiddenAtTransportError) throw cursor;
    if (cursor instanceof AuthRequiredAtTransportError)
      return err({ kind: "auth-required", reason: cursor.message });
    if (cursor instanceof HostMovedAtTransportError)
      return err({
        kind: "auth-required",
        reason: cursor.message,
        moved: true,
      });
    if (cursor instanceof RedirectRefusedAtTransportError)
      return err({
        kind: "transport",
        reason: cursor.message,
        serverCode: `HTTP_${String(cursor.status)}`,
      });
    if (cursor instanceof AgentUnavailableAtTransportError)
      return err({
        kind: "transport",
        reason: cursor.message,
        serverCode: "AGENT_UNAVAILABLE",
      });
    if (cursor instanceof NonJsonAnswerAtTransportError)
      return err({
        kind: "transport",
        reason: cursor.message,
        serverCode: `HTTP_${String(cursor.status)}`,
      });
    cursor = (cursor as { cause?: unknown }).cause;
  }

  if (e instanceof TRPCClientError) {
    const serverCode = trpcErrorCode(e);
    if (serverCode)
      return err({ kind: "transport", reason: e.message, serverCode });
  }

  return err({
    kind: "transport",
    reason:
      e instanceof Error
        ? e.message
        : typeof e === "string"
          ? e
          : "unknown transport failure",
  });
}

export async function trpcCall<T, const E = never>(
  fn: () => Promise<T>,
  mapError?: (e: unknown, code: string | undefined) => E | undefined,
): Promise<Result<T, TransportError | AuthRequiredError | E>> {
  try {
    return ok(await fn());
  } catch (e) {
    const mapped = mapError?.(e, trpcErrorCode(e));
    if (mapped !== undefined) return err(mapped);
    return classifyTrpcError(e);
  }
}
