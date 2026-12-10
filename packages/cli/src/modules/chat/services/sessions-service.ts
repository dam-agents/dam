import { SessionType, type SessionView } from "api-server-api";
import { err, ok, type Result } from "../../../result.js";
import type { AuthRequiredError, TransportError } from "../../shared/errors.js";
import type { AcpSessionClient } from "../infrastructure/acp-session-client.js";
import { errorMessage } from "../../shared/error-message.js";

export type ChatStrategy =
  | { kind: "new" }
  | { kind: "continue" }
  | { kind: "resume"; sessionId: string };

export interface SessionsPort {
  list(
    agentId: string,
  ): Promise<
    Result<readonly SessionView[], TransportError | AuthRequiredError>
  >;
  latestChat(
    agentId: string,
  ): Promise<Result<string | null, TransportError | AuthRequiredError>>;
}

function transportError(e: unknown): TransportError {
  return {
    kind: "transport",
    reason: errorMessage(e),
  };
}

const activityOf = (s: SessionView): string => s.updatedAt ?? s.createdAt;

export function createSessionsPort(deps: {
  acp: AcpSessionClient;
}): SessionsPort {
  return {
    async list(agentId) {
      try {
        return ok(await deps.acp.list(agentId));
      } catch (e) {
        return err(transportError(e));
      }
    },

    async latestChat(agentId) {
      try {
        const chats = (await deps.acp.list(agentId)).filter(
          (s) => s.type === SessionType.Regular,
        );
        const latest = chats.reduce<SessionView | null>(
          (best, s) =>
            best === null || activityOf(s) > activityOf(best) ? s : best,
          null,
        );
        return ok(latest?.sessionId ?? null);
      } catch (e) {
        return err(transportError(e));
      }
    },
  };
}
