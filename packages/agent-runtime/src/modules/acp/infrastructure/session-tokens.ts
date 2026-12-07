const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_CACHE_SIZE = 1_000;

export interface SessionTokenCache {
  tokenOf(ref: string): string | null;
  pending(ref: string): Promise<void> | null;
}

/* UNIT_BOUNDARY_DESCRIPTION: the Session token of each Session reference, which the runtime asks the api-server for over the Agent's own harness route, since only the api-server holds the key that signs it. `pending` answers null when the token is known, and otherwise a wait that ends when the api-server answers, fails or takes longer than the time limit; it never rejects, and a reference whose token could not be had is asked for again the next time a Session of it starts. A harness reads an entry's headers once per Session, so the runtime waits for the token before it sends the Session's session/new, session/load or session/resume. Known tokens are kept, the most recent first, up to a bound. */
export function createSessionTokenCache(deps: {
  issue: (ref: string) => Promise<string>;
  log?: (message: string) => void;
  timeoutMs?: number;
  cacheSize?: number;
}): SessionTokenCache {
  const known = new Map<string, string>();
  const inFlight = new Map<string, Promise<void>>();
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const size = deps.cacheSize ?? DEFAULT_CACHE_SIZE;

  async function fetchToken(ref: string): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const token = await Promise.race([
        deps.issue(ref),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`no answer within ${timeoutMs} ms`)),
            timeoutMs,
          );
        }),
      ]);
      known.set(ref, token);
      if (known.size > size) known.delete(known.keys().next().value!);
    } catch (err) {
      deps.log?.(
        `[session-token] no Session token, so this Session's Connection calls act for nobody: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    tokenOf(ref) {
      const token = known.get(ref);
      if (token === undefined) return null;
      known.delete(ref);
      known.set(ref, token);
      return token;
    },
    pending(ref) {
      if (known.has(ref)) return null;
      const waiting = inFlight.get(ref);
      if (waiting) return waiting;
      const started = fetchToken(ref).finally(() => inFlight.delete(ref));
      inFlight.set(ref, started);
      return started;
    },
  };
}
