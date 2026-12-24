import { parentPort, Worker } from "node:worker_threads";

import type { StaticPageProblem } from "api-server-api/static-page";
import { match } from "ts-pattern";

import { formatError } from "../../../core/format-error.js";
import { getLogger } from "../../../core/logger.js";
import type { StaticPages } from "../domain/static-pages.js";
import {
  createStaticPages,
  type StaticPagesOptions,
} from "./static-page-renderer.js";

const CHECK_LIMIT_MS = 3_000;
const RENDER_LIMIT_MS = 10_000;
const READY = "ready";

type Job =
  | { call: "check"; args: Parameters<StaticPages["check"]> }
  | { call: "checkDrawing"; args: Parameters<StaticPages["checkDrawing"]> }
  | { call: "render"; args: Parameters<StaticPages["render"]> };

interface Request {
  options: StaticPagesOptions;
  job: Job;
}

type Answer = { ok: true; value: unknown } | { ok: false; error: string };

interface Thread {
  worker: Worker;
  ready: Promise<void>;
  settle: (answer: Answer) => void;
}

const TOO_SLOW: StaticPageProblem = {
  kind: "too-slow",
  detail: "",
  line: null,
};

export function serveStaticPages(): void {
  parentPort?.on("message", ({ options, job }: Request) => {
    const pages = createStaticPages(options);
    const work: Promise<unknown> = match(job)
      .with({ call: "check" }, ({ args }) => pages.check(...args))
      .with({ call: "checkDrawing" }, ({ args }) => pages.checkDrawing(...args))
      .with({ call: "render" }, ({ args }) => pages.render(...args))
      .exhaustive();
    work.then(
      (value) => parentPort?.postMessage({ ok: true, value } satisfies Answer),
      (error: unknown) =>
        parentPort?.postMessage({
          ok: false,
          error: formatError(error),
        } satisfies Answer),
    );
  });
  parentPort?.postMessage(READY);
}

/* UNIT_BOUNDARY_DESCRIPTION: draws static pages in a thread of their own. An Agent chooses the text, and some texts take a parser minutes, so the server that everybody shares never waits for it: a job over its time ends with its thread, and the next one gets a new thread. A publish has less time than a view, so what was published can be shown. The time starts when the thread is ready, so a slow start refuses no page. One job runs at a time. The thread gets no environment, since it reads untrusted text and needs nothing of it. */
export function createStaticPagesInWorker(thread: {
  entry: URL;
  execArgv?: string[];
}): (options: StaticPagesOptions) => StaticPages {
  let running: Thread | null = null;
  let last: Promise<unknown> = Promise.resolve();

  const start = (): Thread => {
    const worker = new Worker(thread.entry, {
      env: {},
      execArgv: thread.execArgv ?? [],
      resourceLimits: { maxOldGenerationSizeMb: 512 },
    });
    worker.unref();
    const started: Thread = {
      worker,
      settle: () => {},
      ready: new Promise((resolve) => {
        const ended = (error: string) => {
          if (running === started) running = null;
          resolve();
          started.settle({ ok: false, error });
        };
        worker.on("message", (message: Answer | typeof READY) => {
          if (message === READY) resolve();
          else started.settle(message);
        });
        worker.on("error", (error) => ended(formatError(error)));
        worker.on("exit", () => ended("the thread ended"));
      }),
    };
    return started;
  };

  const run = async (
    request: Request,
    limitMs: number,
  ): Promise<Answer | null> => {
    const current = (running ??= start());
    await current.ready;
    if (running !== current)
      return { ok: false, error: "the thread did not start" };
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        running = null;
        current.settle = () => {};
        void current.worker.terminate();
        resolve(null);
      }, limitMs);
      current.settle = (answer) => {
        clearTimeout(timer);
        current.settle = () => {};
        resolve(answer);
      };
      current.worker.postMessage(request);
    });
  };

  const queued = (request: Request, limitMs: number) => {
    const turn = last.then(() => run(request, limitMs));
    last = turn.catch(() => {});
    return turn;
  };

  const failed = (call: Job["call"], error: string): never => {
    getLogger().warn({ call, error }, "artifact_library.static_page_failed");
    throw new Error("the static page could not be read");
  };

  return (options) => {
    const problems = async (
      job: Exclude<Job, { call: "render" }>,
    ): Promise<StaticPageProblem[]> => {
      const answer = await queued({ options, job }, CHECK_LIMIT_MS);
      if (answer === null) return [TOO_SLOW];
      if (!answer.ok) return failed(job.call, answer.error);
      return answer.value as StaticPageProblem[];
    };
    return {
      check: (...args) => problems({ call: "check", args }),
      checkDrawing: (...args) => problems({ call: "checkDrawing", args }),
      async render(...args) {
        const answer = await queued(
          { options, job: { call: "render", args } },
          RENDER_LIMIT_MS,
        );
        if (answer === null) return null;
        if (!answer.ok) return failed("render", answer.error);
        return answer.value as string | null;
      },
    };
  };
}
