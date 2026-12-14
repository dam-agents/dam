import { readFileSync } from "node:fs";
import { Worker } from "node:worker_threads";

import { loadYamlDocument } from "../../../core/yaml-document.js";

const WORKER_BOOTSTRAP = `
const { parentPort, workerData } = require("node:worker_threads");
(async () => {
  const mod = await import(workerData.moduleUrl);
  const fn = mod[workerData.exportName] ?? mod.default;
  if (typeof fn !== "function") {
    throw new Error("export " + workerData.exportName + " is not a function");
  }
  parentPort.on("message", async (msg) => {
    try {
      const result = await fn(msg.input);
      parentPort.postMessage({ id: msg.id, result });
    } catch (error) {
      parentPort.postMessage({
        id: msg.id,
        error: String((error && error.message) || error),
      });
    }
  });
  parentPort.postMessage({ ready: true });
})().catch((error) => {
  parentPort.postMessage({
    fatal: String((error && error.message) || error),
  });
});
`;

interface StartedWorker {
  worker: Worker;
  ready: Promise<boolean>;
}

interface WorkerHandle extends StartedWorker {
  inFlight: Map<number, (outcome: WorkerCallOutcome) => void>;
}

export type WorkerCallOutcome =
  { ok: true; result: unknown } | { ok: false; error: string };

export interface WorkerCall {
  call(
    input: unknown,
    timeoutMs: number,
    opts?: { stopOnTimeout?: boolean },
  ): Promise<WorkerCallOutcome>;
  warm(): void;
}

export const DEFAULT_EXPORT_NAME = "loadHistory";

const prestarted = new Map<string, StartedWorker>();

const workerKey = (modulePath: string, exportName: string): string =>
  `${modulePath}#${exportName}`;

function startWorker(
  modulePath: string,
  exportName: string,
  log: (msg: string) => void,
  label = "history provider",
): StartedWorker {
  const worker = new Worker(WORKER_BOOTSTRAP, {
    eval: true,
    workerData: {
      moduleUrl: modulePath.startsWith("data:")
        ? modulePath
        : new URL(`file://${modulePath}`).href,
      exportName,
    },
  });
  worker.unref();
  const ready = new Promise<boolean>((resolve) => {
    const onFirst = (msg: { ready?: boolean; fatal?: string }): void => {
      if (msg.ready === true) {
        resolve(true);
        return;
      }
      if (msg.fatal !== undefined) {
        log(`${label} module failed to load: ${msg.fatal}`);
        resolve(false);
        return;
      }
    };
    worker.once("message", onFirst);
    worker.once("error", (error) => {
      log(
        `${label} worker error: ${error instanceof Error ? error.message : String(error)}`,
      );
      resolve(false);
    });
  });
  return { worker, ready };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Starts the worker of every session-history module
 * the given runtime manifests declare, before the server bundle loads. On a vm
 * machine the module's import takes most of a second of file reads, and a
 * worker started only once the server listens is still importing when the
 * first session load after a wake asks for it. The worker provider of the same
 * module and export takes the started worker over. A manifest that does not
 * parse here starts nothing: the server reads every manifest again and
 * reports it.
 */
export function prestartHistoryWorkers(
  manifestPaths: readonly string[],
  log: (msg: string) => void,
): void {
  for (const path of manifestPaths) {
    let declared: { module?: unknown; exportName?: unknown } | undefined;
    try {
      declared = (
        loadYamlDocument(readFileSync(path, "utf8")) as {
          sessionHistory?: typeof declared;
        } | null
      )?.sessionHistory;
    } catch {
      continue;
    }
    if (typeof declared?.module !== "string") continue;
    const exportName =
      typeof declared.exportName === "string"
        ? declared.exportName
        : DEFAULT_EXPORT_NAME;
    const key = workerKey(declared.module, exportName);
    if (!prestarted.has(key)) {
      prestarted.set(key, startWorker(declared.module, exportName, log));
    }
  }
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Hosts one image-declared module export in one
 * persistent worker thread and calls it with one input at a time per request
 * id. The worker is the one the runtime's entry point started for this module
 * and export, or else spawned on first use. Every failure — spawn, import, the
 * export throwing, a crash, a timeout — settles that call as not ok with its
 * reason; a dead worker is respawned on the next call. A timeout settles the
 * call only, and the export may still be running in the worker, unless the
 * caller asks to stop the worker on a timeout.
 */
export function createWorkerCall(deps: {
  modulePath: string;
  exportName: string;
  label: string;
  log: (msg: string) => void;
}): WorkerCall {
  let handle: WorkerHandle | null = null;
  let nextId = 1;

  function ensureWorker(): WorkerHandle {
    if (handle) return handle;
    const key = workerKey(deps.modulePath, deps.exportName);
    const taken = prestarted.get(key);
    prestarted.delete(key);
    const started =
      taken ??
      startWorker(deps.modulePath, deps.exportName, deps.log, deps.label);
    const inFlight = new Map<number, (outcome: WorkerCallOutcome) => void>();
    const created: WorkerHandle = { ...started, inFlight };
    started.worker.on(
      "message",
      (msg: { id?: number; result?: unknown; error?: string }) => {
        if (typeof msg.id !== "number") return;
        const settle = inFlight.get(msg.id);
        if (!settle) return;
        inFlight.delete(msg.id);
        settle(
          msg.error !== undefined
            ? { ok: false, error: msg.error }
            : { ok: true, result: msg.result },
        );
      },
    );
    const dropWorker = (): void => {
      if (handle === created) handle = null;
      for (const settle of inFlight.values()) {
        settle({ ok: false, error: "the worker stopped" });
      }
      inFlight.clear();
    };
    started.worker.on("error", dropWorker);
    started.worker.on("exit", dropWorker);
    handle = created;
    return created;
  }

  return {
    warm: () => void ensureWorker(),
    async call(input, timeoutMs, opts) {
      const current = ensureWorker();
      if (!(await current.ready)) {
        if (handle === current) handle = null;
        void current.worker.terminate();
        return { ok: false, error: "the module did not load" };
      }
      const id = nextId++;
      return new Promise<WorkerCallOutcome>((resolve) => {
        const timer = setTimeout(() => {
          current.inFlight.delete(id);
          const stopped = opts?.stopOnTimeout === true;
          if (stopped) {
            if (handle === current) handle = null;
            void current.worker.terminate();
          }
          resolve({
            ok: false,
            error: `timed out after ${timeoutMs}ms${stopped ? "; the worker was stopped" : ""}`,
          });
        }, timeoutMs);
        current.inFlight.set(id, (outcome) => {
          clearTimeout(timer);
          resolve(outcome);
        });
        current.worker.postMessage({ id, input });
      });
    },
  };
}
