const ATTEMPT_TIMEOUT_MS = 5_000;
const FIRST_RETRY_MS = 100;
const LONGEST_RETRY_MS = 30_000;

function bounded<T>(
  attempt: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const abort = new AbortController();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      abort.abort();
      reject(new Error(`no answer in ${timeoutMs} ms`));
    }, timeoutMs);
    attempt(abort.signal).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: says `hello` until the api-server answers it.
 * Until it answers, the api-server holds no capabilities for the agent and
 * delivers it nothing. The answer is a few database writes, so one attempt
 * waits 5 s at most and is then aborted: a call whose connection died with no
 * reset, as through a gateway pod deleted under it, would otherwise wait out
 * the HTTP client's own 5-minute header timeout. A failed or abandoned attempt
 * is tried again, first after 100 ms, since the usual failure is a wake's own
 * gateway still coming up, then at twice the wait each time, up to 30 s.
 */
export async function helloUntilAnswered<T>(deps: {
  attempt: (signal: AbortSignal) => Promise<T>;
  log: (msg: string) => void;
  attemptTimeoutMs?: number;
}): Promise<T> {
  const timeoutMs = deps.attemptTimeoutMs ?? ATTEMPT_TIMEOUT_MS;
  for (
    let delay = FIRST_RETRY_MS;
    ;
    delay = Math.min(delay * 2, LONGEST_RETRY_MS)
  ) {
    try {
      return await bounded(deps.attempt, timeoutMs);
    } catch (err) {
      deps.log(`[runtime] hello failed: ${(err as Error).message}`);
    }
    await new Promise((r) => setTimeout(r, delay));
  }
}
