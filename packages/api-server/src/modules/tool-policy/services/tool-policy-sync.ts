export interface ToolPolicySync {
  /* UNIT_BOUNDARY_DESCRIPTION: the data version of the last change this process knows of. A decision from an older version is refused. */
  required(): number;
  /* UNIT_BOUNDARY_DESCRIPTION: a tool rule, a grant or a Connection changed: the next push carries a new version, and decisions from older data are refused until it lands. Resolves once that push was tried; it never rejects. */
  changed(): Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: the policy answered from missing or old data, as a restarted sidecar does: push the full data again, unless a push is already under way. */
  refill(): void;
  /* UNIT_BOUNDARY_DESCRIPTION: push the full data now with a new version, and again every period. */
  start(): Promise<void>;
  stop(): void;
}

const DEFAULT_EVERY_MS = 30_000;
const DEFAULT_RETRY_MS = 2_000;

/* UNIT_BOUNDARY_DESCRIPTION: keeps the OPA sidecar's copy of the tool rules in step with the database, which is the source of truth. Each push reads the full data in one consistent read and replaces the sidecar's document, labelled with a version. The version is taken before the read, so a copy is never labelled newer than the rows it holds. A change takes a new version at once, larger than every earlier one and than the clock in milliseconds, so a restarted api-server never reuses a version its sidecar already holds. Pushes run one at a time, and calls while one waits join it. A failed push is tried again after a short wait, and the period pushes again whatever happened, which also refills a sidecar that restarted empty. The periodic push keeps the version: only a change makes older data stale. */
export function createToolPolicySync(deps: {
  data: { read(): Promise<object> };
  store: { put(document: object): Promise<void> };
  log: (message: string) => void;
  now?: () => number;
  everyMs?: number;
  retryMs?: number;
}): ToolPolicySync {
  const now = deps.now ?? Date.now;
  let latest = now();
  let tail: Promise<void> = Promise.resolve();
  let queued: Promise<void> | null = null;
  let running = false;
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let period: ReturnType<typeof setInterval> | null = null;

  function bump(): void {
    latest = Math.max(latest + 1, now());
  }

  function retryLater(): void {
    if (stopped || retry) return;
    retry = setTimeout(() => {
      retry = null;
      void push();
    }, deps.retryMs ?? DEFAULT_RETRY_MS);
    retry.unref?.();
  }

  async function pushOnce(): Promise<void> {
    const version = latest;
    running = true;
    try {
      const data = await deps.data.read();
      await deps.store.put({ ...data, version });
    } catch (err) {
      deps.log(
        `tool policy data push (version ${version}) failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      retryLater();
    } finally {
      running = false;
    }
  }

  function push(): Promise<void> {
    if (queued) return queued;
    const run = tail.then(() => {
      queued = null;
      return pushOnce();
    });
    queued = run;
    tail = run;
    return run;
  }

  return {
    required: () => latest,
    changed() {
      bump();
      return push();
    },
    refill() {
      if (!queued && !running) void push();
    },
    start() {
      stopped = false;
      bump();
      period ??= setInterval(
        () => void push(),
        deps.everyMs ?? DEFAULT_EVERY_MS,
      );
      period.unref?.();
      return push();
    },
    stop() {
      stopped = true;
      if (period) clearInterval(period);
      if (retry) clearTimeout(retry);
      period = null;
      retry = null;
    },
  };
}
