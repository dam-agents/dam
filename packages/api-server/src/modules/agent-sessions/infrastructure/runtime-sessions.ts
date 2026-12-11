import { TRPCClientError } from "@trpc/client";
import { TRPCError } from "@trpc/server";
import type { Session } from "agent-runtime-api";
import { agentServiceClient } from "../../../core/agent-service-client.js";

// UNIT_BOUNDARY_DESCRIPTION: a list and a title change are small reads and writes of the runtime's own store, so a runtime that does not answer well within a command's patience is one that is not running.
const RUNTIME_SESSIONS_TIMEOUT_MS = 10_000;

function notReachable(agentId: string, err: unknown): TRPCError {
  return new TRPCError({
    code: "PRECONDITION_FAILED",
    message: `the runtime of ${agentId} did not answer; the agent must be running`,
    cause: err,
  });
}

const codeOf = (err: unknown): string | undefined =>
  err instanceof TRPCClientError
    ? (err.data as { code?: string } | undefined)?.code
    : undefined;

/* UNIT_BOUNDARY_DESCRIPTION: the session calls of one Agent's own runtime, as the platform makes them for a procedure that already decided the call: the list and a title change by session id. A session the runtime does not track is false; a runtime that cannot be reached is a refusal that says the Agent must be running. */
export function createRuntimeSessions(namespace: string) {
  const client = (agentId: string) =>
    agentServiceClient(agentId, namespace, {
      timeoutMs: RUNTIME_SESSIONS_TIMEOUT_MS,
      batch: false,
    });
  return {
    async list(
      agentId: string,
      query: { sessionId?: string; limit: number },
    ): Promise<Session[]> {
      try {
        return (await client(agentId).sessions.list.query(query)).sessions;
      } catch (err) {
        if (codeOf(err) !== undefined) throw err;
        throw notReachable(agentId, err);
      }
    },
    async setTitle(
      agentId: string,
      input: { sessionId: string; title: string | null },
    ): Promise<boolean> {
      try {
        await client(agentId).sessions.setTitle.mutate(input);
        return true;
      } catch (err) {
        const code = codeOf(err);
        if (code === "NOT_FOUND") return false;
        if (code !== undefined) throw err;
        throw notReachable(agentId, err);
      }
    },
  };
}
