import type { ActingFor, ActingPerson } from "../domain/acting-for.js";
import type { SessionTokens } from "../domain/session-token.js";

/* UNIT_BOUNDARY_DESCRIPTION: the Session a Session reference names on one Agent's runtime, or null when the runtime does not know it. The answer can change: a rewind gives the reference to a new Session. */
export type SessionOfRef = (
  agentId: string,
  ref: string,
) => Promise<string | null>;

/* UNIT_BOUNDARY_DESCRIPTION: whom an Agent acts for in the Session that made a call. The call carries its Session token; the token's signature is checked and its Agent must be the calling Agent, and the Session reference it names is mapped to the Session the relay knows by asking the Agent's runtime; the record answers the people of that Session's open turns. A call without a token, with one that does not verify or names another Agent, with a reference the runtime does not know, or whose runtime cannot be asked acts for nobody, which a company rule that covers the call refuses. A plain reference is never read. The runtime is asked at every call, since a rewind gives the reference to a new Session. */
export function createSessionPeople(deps: {
  actingFor: Pick<ActingFor, "of">;
  tokens: Pick<SessionTokens, "verify">;
  sessionOfRef: SessionOfRef;
  warn?: (message: string) => void;
}): {
  of(agentId: string, sessionToken: string | null): Promise<ActingPerson[]>;
} {
  async function sessionOf(
    agentId: string,
    ref: string,
  ): Promise<string | null> {
    try {
      return await deps.sessionOfRef(agentId, ref);
    } catch (err) {
      deps.warn?.(
        `the Session of a tool call of ${agentId} could not be read, so it acts for nobody: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }
  return {
    async of(agentId, sessionToken) {
      const token = sessionToken?.trim();
      if (!token) return [];
      const claims = await deps.tokens.verify(token);
      if (claims === null || claims.agentId !== agentId) {
        deps.warn?.(
          `a tool call of ${agentId} carried a Session token that ${claims === null ? "does not verify" : "names another Agent"}, so it acts for nobody`,
        );
        return [];
      }
      const sessionId = await sessionOf(agentId, claims.ref);
      return sessionId === null ? [] : deps.actingFor.of(agentId, sessionId);
    },
  };
}
