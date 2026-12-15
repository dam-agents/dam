import type { ActingFor, ActingPerson } from "../domain/acting-for.js";
import type { SessionTokens } from "../domain/session-token.js";

const DEFAULT_CACHE_SIZE = 1_000;

/* UNIT_BOUNDARY_DESCRIPTION: the Session a Session reference names on one Agent's runtime, or null when the runtime does not know it. A Session keeps its reference, so an answer holds. */
export type SessionOfRef = (
  agentId: string,
  ref: string,
) => Promise<string | null>;

/* UNIT_BOUNDARY_DESCRIPTION: whom an Agent acts for in the Session that made a call. The call carries its Session token; the token's signature is checked and its Agent must be the calling Agent, and the Session reference it names is mapped to the Session the relay knows by asking the Agent's runtime; the record answers the people of that Session's open turns. A call without a token, with one that does not verify or names another Agent, with a reference the runtime does not know, or whose runtime cannot be asked acts for nobody. A plain reference is never read. Known references are kept, the most recent first, up to a bound, so a Session's calls ask the runtime once. */
export function createSessionPeople(deps: {
  actingFor: Pick<ActingFor, "of">;
  tokens: Pick<SessionTokens, "verify">;
  sessionOfRef: SessionOfRef;
  warn?: (message: string) => void;
  cacheSize?: number;
}): {
  of(agentId: string, sessionToken: string | null): Promise<ActingPerson[]>;
} {
  const known = new Map<string, string>();
  const size = deps.cacheSize ?? DEFAULT_CACHE_SIZE;
  async function sessionOf(
    agentId: string,
    ref: string,
  ): Promise<string | null> {
    const key = `${agentId}\n${ref}`;
    const cached = known.get(key);
    if (cached !== undefined) {
      known.delete(key);
      known.set(key, cached);
      return cached;
    }
    let sessionId: string | null;
    try {
      sessionId = await deps.sessionOfRef(agentId, ref);
    } catch (err) {
      deps.warn?.(
        `the Session of a tool call of ${agentId} could not be read, so it acts for nobody: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
    if (sessionId === null) return null;
    known.set(key, sessionId);
    if (known.size > size) known.delete(known.keys().next().value!);
    return sessionId;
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
