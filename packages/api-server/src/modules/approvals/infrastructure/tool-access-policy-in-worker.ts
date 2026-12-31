import { parentPort, Worker, workerData } from "node:worker_threads";
import { loadPolicy } from "@open-policy-agent/opa-wasm";

import { formatError } from "../../../core/format-error.js";
import { getLogger } from "../../../core/logger.js";
import type {
  ToolAccessAsker,
  ToolAccessPolicy,
  ToolAccessQuestion,
} from "../domain/tool-access-policy.js";
import { decisionOf, jsonOf } from "./wasm-tool-access-policy.js";

const READY = "ready";
const PAGE_BYTES = 65_536;
const START_LIMIT_MS = 10_000;

interface ThreadData {
  module: WebAssembly.Module;
  memoryBytes: number;
}

type Answer =
  | { ok: true; result: unknown; memoryBytes: number }
  | { ok: false; error: string };

interface Thread {
  ready: Promise<boolean>;
  ended: boolean;
  settle: (answer: Answer) => void;
  post: (question: ToolAccessQuestion) => void;
  stop: () => void;
}

interface Slot {
  thread: Thread | null;
  busy: boolean;
}

interface Waiting {
  agent: string;
  question: ToolAccessQuestion;
  timer: ReturnType<typeof setTimeout>;
  answer: (answer: Answer) => void;
}

/* UNIT_BOUNDARY_DESCRIPTION: the thread's side: one instance of the policy, whose memory may not grow past the bound it was given. It writes each question as the policy reads it and evaluates it, so all the work a question costs is done here, within the bound of time. A failure is answered, and the server then ends the thread, so the next question gets a fresh instance in a new one. Each answer says how much memory the instance holds. */
export async function serveToolAccessPolicy(): Promise<void> {
  const { module, memoryBytes } = workerData as ThreadData;
  const policy = await loadPolicy(module, {
    initial: 5,
    maximum: Math.floor(memoryBytes / PAGE_BYTES),
  });
  parentPort?.on("message", (question: ToolAccessQuestion) => {
    let answer: Answer;
    try {
      const [result] = policy.evaluate(jsonOf(question));
      answer = {
        ok: true,
        result: result?.result,
        memoryBytes: policy.mem.buffer.byteLength,
      };
    } catch (error) {
      answer = { ok: false, error: formatError(error) };
    }
    parentPort?.postMessage(answer);
  });
  parentPort?.postMessage(READY);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the tool-access policy run in threads of its own,
 * within a time and a memory bound. An Agent writes the request the policy
 * reads, and some requests take the policy seconds or more, so the server that
 * every tenant shares never waits for one: a question over its time ends with
 * its thread, and is refused as undecided like every other failure of the
 * policy. A thread that failed is replaced at once, and one whose instance
 * kept more memory than `keepBytes` is replaced once no question waits, since
 * that memory never shrinks and a new thread takes time to start.
 * The time starts when the question reaches a ready thread, so a slow start
 * refuses nothing; a thread that is not ready within its own bound, or cannot
 * be made, counts as failed. Questions are served by owner, so an owner's
 * sub-agents count with it. A free thread goes first to the waiting owners with
 * no question in a thread, the one served longest ago first, and only then to an
 * owner that already has one; within an owner, to its Agent served longest ago.
 * So another owner's question waits for at most the question in each thread,
 * one Agent's backlog leaves its owner's other Agents their turns, and one owner
 * alone may use every thread. A question that waits longer than its bound is
 * refused the same way. The threads get no environment. The returned promise
 * settles once every thread is ready, so a policy that does not load stops the
 * start.
 */
export async function startToolAccessPolicyInWorkers(options: {
  entry: URL;
  execArgv?: string[];
  module: WebAssembly.Module;
  threads: number;
  limitMs: number;
  waitMs: number;
  memoryBytes: number;
  keepBytes: number;
}): Promise<ToolAccessPolicy> {
  const failed = (error: string): Thread => {
    getLogger().error({ error }, "tool_access.policy_thread_failed");
    return {
      ready: Promise.resolve(false),
      ended: true,
      settle: () => {},
      post: () => {},
      stop: () => {},
    };
  };

  const start = (): Thread => {
    let worker: Worker;
    try {
      worker = new Worker(options.entry, {
        env: {},
        execArgv: options.execArgv ?? [],
        workerData: {
          module: options.module,
          memoryBytes: options.memoryBytes,
        } satisfies ThreadData,
        resourceLimits: { maxOldGenerationSizeMb: 64 },
      });
    } catch (error) {
      return failed(formatError(error));
    }
    worker.unref();
    const started: Thread = {
      ended: false,
      settle: () => {},
      post: (question) => worker.postMessage(question),
      stop: () => void worker.terminate(),
      ready: new Promise((resolve) => {
        const ended = (error: string) => {
          clearTimeout(late);
          started.ended = true;
          resolve(false);
          started.settle({ ok: false, error });
        };
        const late = setTimeout(() => {
          ended("the thread did not start in time");
          void worker.terminate();
        }, START_LIMIT_MS);
        late.unref();
        worker.on("message", (message: Answer | typeof READY) => {
          if (message !== READY) started.settle(message);
          else if (!started.ended) {
            clearTimeout(late);
            resolve(true);
          }
        });
        worker.on("error", (error) => ended(formatError(error)));
        worker.on("exit", () => ended("the thread ended"));
      }),
    };
    return started;
  };

  const slots: Slot[] = Array.from({ length: options.threads }, () => ({
    thread: start(),
    busy: false,
  }));
  /* UNIT_BOUNDARY_DESCRIPTION: the questions waiting for a thread, by owner, each in the order it came. */
  const waiting = new Map<string, Waiting[]>();
  /* UNIT_BOUNDARY_DESCRIPTION: how many questions each owner has in a thread now. */
  const asking = new Map<string, number>();
  /* UNIT_BOUNDARY_DESCRIPTION: when each owner with a question waiting or in a thread was last served, and each of its Agents; one never served comes before any other. */
  const servedAt = new Map<
    string,
    { at: number; agents: Map<string, number> }
  >();
  let served = 0;

  const forget = (owner: string) => {
    if (!asking.has(owner) && !waiting.has(owner)) servedAt.delete(owner);
  };

  const ask = async (
    slot: Slot,
    question: ToolAccessQuestion,
  ): Promise<Answer> => {
    if (slot.thread?.ended) slot.thread = null;
    const thread = (slot.thread ??= start());
    if (!(await thread.ready)) {
      slot.thread = null;
      return { ok: false, error: "the thread did not start" };
    }
    const end = () => {
      if (slot.thread === thread) slot.thread = start();
      thread.settle = () => {};
      thread.stop();
    };
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        end();
        resolve({ ok: false, error: `took longer than ${options.limitMs} ms` });
      }, options.limitMs);
      thread.settle = (answer) => {
        clearTimeout(timer);
        thread.settle = () => {};
        if (!answer.ok) end();
        else if (answer.memoryBytes > options.keepBytes && waiting.size === 0) {
          getLogger().info(
            { memoryBytes: answer.memoryBytes },
            "tool_access.policy_thread_replaced",
          );
          end();
        }
        resolve(answer);
      };
      try {
        thread.post(question);
      } catch (error) {
        thread.settle({ ok: false, error: formatError(error) });
      }
    });
  };

  const nextOwner = () => {
    const rank = (owner: string) =>
      [
        (asking.get(owner) ?? 0) > 0 ? 1 : 0,
        servedAt.get(owner)?.at ?? -1,
      ] as const;
    let next = waiting.keys().next().value as string;
    for (const owner of waiting.keys()) {
      const [busy, at] = rank(owner);
      const [nextBusy, nextAt] = rank(next);
      if (busy < nextBusy || (busy === nextBusy && at < nextAt)) next = owner;
    }
    return next;
  };

  const next = () => {
    for (const slot of slots) {
      if (slot.busy) continue;
      if (waiting.size === 0) return;
      const owner = nextOwner();
      const list = waiting.get(owner)!;
      const turns = servedAt.get(owner) ?? { at: -1, agents: new Map() };
      const turnOf = (w: Waiting) => turns.agents.get(w.agent) ?? -1;
      const first = list.reduce((a, b) => (turnOf(b) < turnOf(a) ? b : a));
      const rest = list.filter((w) => w !== first);
      if (rest.length > 0) waiting.set(owner, rest);
      else waiting.delete(owner);
      clearTimeout(first.timer);
      slot.busy = true;
      asking.set(owner, (asking.get(owner) ?? 0) + 1);
      turns.at = served += 1;
      turns.agents.set(first.agent, served);
      servedAt.set(owner, turns);
      void ask(slot, first.question).then((answer) => {
        slot.busy = false;
        const left = (asking.get(owner) ?? 1) - 1;
        if (left > 0) asking.set(owner, left);
        else asking.delete(owner);
        forget(owner);
        first.answer(answer);
        next();
      });
    }
  };

  const queue = (asker: ToolAccessAsker, question: ToolAccessQuestion) =>
    new Promise<Answer>((answer) => {
      const { owner, agent } = asker;
      const entry: Waiting = {
        agent,
        question,
        answer,
        timer: setTimeout(() => {
          const left = (waiting.get(owner) ?? []).filter((w) => w !== entry);
          if (left.length > 0) waiting.set(owner, left);
          else waiting.delete(owner);
          forget(owner);
          answer({
            ok: false,
            error: `waited longer than ${options.waitMs} ms for a thread`,
          });
        }, options.waitMs),
      };
      waiting.set(owner, [...(waiting.get(owner) ?? []), entry]);
      next();
    });

  const ready = await Promise.all(slots.map(({ thread }) => thread?.ready));
  if (!ready.every(Boolean)) {
    for (const { thread } of slots) thread?.stop();
    throw new Error("the tool-access policy did not start");
  }

  return {
    async decide(question, asker) {
      const answer = await queue(asker, question);
      if (!answer.ok)
        throw new Error(`the tool-access policy failed: ${answer.error}`);
      return decisionOf(answer.result);
    },
  };
}
