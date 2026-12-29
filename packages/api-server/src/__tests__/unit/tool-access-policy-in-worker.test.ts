// TEST_OVERVIEW: The tool-access policy runs in threads of its own, within a time and a memory bound. An Agent writes the request the policy reads, so the server never waits for the policy, not even to write the question: a question over its time or its memory is refused as undecided, while the server's own loop goes on, and the next question is answered by a fresh thread. A thread whose policy kept much memory is replaced once no question waits. The waiting owners with no question in a thread take the free threads first, in turn, and within an owner its Agents take turns, so one owner's slow requests hold up another's by one question at most, one Agent's leave its owner's other Agents their turns, and an owner alone may use every thread; a question that waits too long for a thread is refused the same way. A question that cannot be sent to a thread is refused. A policy that does not load, or a thread that cannot be made, stops the start.
import { afterEach, describe, expect, it } from "vitest";

import { configureLogger } from "../../core/logger.js";

import type { ToolAccessGrant } from "../../modules/approvals/domain/tool-access-policy.js";
import { startToolAccessPolicyInWorkers } from "../../modules/approvals/infrastructure/tool-access-policy-in-worker.js";
import {
  callOf,
  questionOf,
  toolAccessPolicy,
  toolAccessPolicyWasm,
} from "../helpers/tool-access-policy.js";

const HOST = "mcp.example.com";
const entry = new URL("../../tool-access-policy-worker.ts", import.meta.url);
const module = await WebAssembly.compile(toolAccessPolicyWasm);

const grantOf = (id: string, tools = 2): ToolAccessGrant => ({
  connection: {
    id,
    name: id,
    templateId: "custom-mcp",
    toolAccess: {
      mode: "needs-approval",
      tools: Array.from({ length: tools }, (_, i) => ({
        name: `read_${i}`,
        readOnly: true,
      })),
      listedAt: null,
      listError: null,
    },
  },
  toolAccess: null,
  channels: null,
  template: null,
  hosts: { server: HOST, mcp: HOST, template: null, injects: [] },
});

/* UNIT_BOUNDARY_DESCRIPTION: who asks: an owner, and its Agent, named as the owner unless given. */
const as = (owner: string, agent = owner) => ({ owner, agent });

const slowOf = (calls: number) =>
  questionOf(
    HOST,
    ["a", "b", "c", "d", "e"].map((id) => grantOf(id, 200)),
    Array(calls).fill(callOf("read_199")),
  );

const grants = [grantOf("conn-a")];
const one = questionOf(HOST, grants, [callOf("read_1")]);
const write = questionOf(HOST, grants, [callOf("write")]);
const slow = slowOf(1800);

type Bounds = Parameters<typeof startToolAccessPolicyInWorkers>[0];

const start = (
  bounds: Partial<
    Pick<
      Bounds,
      | "execArgv"
      | "threads"
      | "limitMs"
      | "waitMs"
      | "memoryBytes"
      | "keepBytes"
    >
  > = {},
) =>
  startToolAccessPolicyInWorkers({
    entry,
    execArgv: ["--import", "tsx"],
    module,
    threads: 2,
    limitMs: 5_000,
    waitMs: 10_000,
    memoryBytes: 256 * 2 ** 20,
    keepBytes: 256 * 2 ** 20,
    ...bounds,
  });

/* UNIT_BOUNDARY_DESCRIPTION: watches this thread's own loop: the longest time it went without running a timer that asks to run every 10 ms. */
const ticking = () => {
  let last = performance.now();
  let longest = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  }, 10);
  return () => {
    clearInterval(timer);
    return Math.max(longest, performance.now() - last);
  };
};

const logged = () => {
  const lines: string[] = [];
  configureLogger({ level: "info", write: (line) => lines.push(line) });
  return (message: string) =>
    lines.filter((line) => JSON.parse(line).msg === message).length;
};

afterEach(() => configureLogger({ level: "error", write: () => {} }));

describe("the tool-access policy in threads of its own", () => {
  // TEST_SCENARIO: the threads answer what the policy answers in this process.
  it("decides as the policy does", async () => {
    const policy = await start();
    for (const question of [one, write, slow])
      expect(await policy.decide(question, as("agent-1"))).toEqual(
        await toolAccessPolicy.decide(question, as("agent-1")),
      );
  }, 60_000);

  // TEST_SCENARIO: a question that takes longer than the bound is refused while the server's own loop goes on, and the next question is answered by a new thread.
  it("refuses a question over its time without stopping the server", async () => {
    const policy = await start({ limitMs: 50 });
    const stop = ticking();
    await expect(policy.decide(slow, as("agent-1"))).rejects.toThrow(
      "took longer than 50 ms",
    );
    expect(stop()).toBeLessThan(40);
    expect((await policy.decide(one, as("agent-1"))).outcome).toBe("pass");
  }, 60_000);

  // TEST_SCENARIO: a question that is slow to write as the policy reads it, an argument of 8 MiB of newlines, is written in the thread, within its time, so the server's own loop goes on.
  it("writes the question in the thread", async () => {
    const policy = await start({ limitMs: 50 });
    const long = questionOf(HOST, grants, [
      callOf("read_1", { text: "\n".repeat(8 * 2 ** 20) }),
    ]);
    const stop = ticking();
    await expect(policy.decide(long, as("agent-1"))).rejects.toThrow(
      "took longer than 50 ms",
    );
    expect(stop()).toBeLessThan(40);
  }, 60_000);

  // TEST_SCENARIO: an ordinary argument dense with escapes, 3 MiB of quoted CSV, is written and decided within the production bounds.
  it("decides an argument dense with escapes", async () => {
    const policy = await start({ limitMs: 1_000 });
    const csv = questionOf(HOST, grants, [
      callOf("read_1", { text: '"a","b"\n'.repeat((3 * 2 ** 20) / 8) }),
    ]);
    expect((await policy.decide(csv, as("agent-1"))).outcome).toBe("pass");
  }, 60_000);

  // TEST_SCENARIO: a thread whose policy grew past the memory it may keep is replaced once it has answered and no question waits; one that stayed small is kept.
  it("replaces a thread that kept much memory", async () => {
    const count = logged();
    const policy = await start({ threads: 1, keepBytes: 16 * 2 ** 20 });
    expect((await policy.decide(slow, as("agent-1"))).outcome).toBe("pass");
    expect((await policy.decide(one, as("agent-1"))).outcome).toBe("pass");
    expect((await policy.decide(one, as("agent-1"))).outcome).toBe("pass");
    expect(count("tool_access.policy_thread_replaced")).toBe(1);
  }, 60_000);

  // TEST_SCENARIO: a question whose evaluation needs more memory than the bound is refused, again and again, and the next question is still answered.
  it("refuses a question over its memory", async () => {
    const policy = await start({ threads: 1, memoryBytes: 8 * 2 ** 20 });
    for (let i = 0; i < 10; i++)
      await expect(policy.decide(slow, as("agent-1"))).rejects.toThrow(
        "the tool-access policy failed",
      );
    expect((await policy.decide(one, as("agent-1"))).outcome).toBe("pass");
  }, 60_000);

  // TEST_SCENARIO: one owner's slow questions take both threads, the second slower than the first, and a third waits; another owner's question takes the first thread that comes free, before that third.
  it("keeps one owner's slow questions from holding up another's", async () => {
    const policy = await start();
    const answered: string[] = [];
    const ask = (question: typeof one, label: string) =>
      policy
        .decide(question, as(label.split(":")[0]!))
        .then(() => answered.push(label));
    await Promise.all([
      ask(slowOf(900), "owner-slow:1"),
      ask(slowOf(1800), "owner-slow:2"),
      ask(slowOf(900), "owner-slow:3"),
      ask(one, "owner-other:1"),
    ]);
    expect(answered[1]).toBe("owner-other:1");
  }, 60_000);

  // TEST_SCENARIO: one Agent's slow questions take both threads and more wait; another Agent of the same owner takes the first thread that comes free, before the first Agent's later questions.
  it("keeps one Agent's slow questions from holding up its owner's other Agents", async () => {
    const policy = await start();
    const answered: string[] = [];
    const ask = (question: typeof one, agent: string) =>
      policy
        .decide(question, as("owner-1", agent))
        .then(() => answered.push(agent));
    await Promise.all([
      ...Array.from({ length: 4 }, () => ask(slow, "agent-busy")),
      ask(one, "agent-other"),
    ]);
    expect(answered.indexOf("agent-other")).toBeLessThan(3);
  }, 60_000);

  // TEST_SCENARIO: one owner has a slow question in one thread and another owner's questions take turns in the other; when that thread comes free, the other owner, with no question in a thread, goes before the slow owner's second question.
  it("gives a second thread to a busy owner only when no other owner waits", async () => {
    const policy = await start();
    const answered: string[] = [];
    const ask = (question: typeof one, label: string) =>
      policy
        .decide(question, as(label.split(":")[0]!))
        .then(() => answered.push(label));
    await Promise.all([
      ask(slow, "owner-slow:1"),
      ask(one, "owner-quick:1"),
      ask(slow, "owner-slow:2"),
      ask(one, "owner-quick:2"),
    ]);
    expect(answered.indexOf("owner-quick:2")).toBeLessThan(
      answered.indexOf("owner-slow:1"),
    );
  }, 60_000);

  // TEST_SCENARIO: a question that cannot be sent to a thread is refused, and the next question is answered by a new thread.
  it("refuses a question that cannot be sent to a thread", async () => {
    const policy = await start({ threads: 1 });
    const unsendable = questionOf(HOST, grants, [
      callOf("read_1", { text: (() => "") as unknown as string }),
    ]);
    await expect(policy.decide(unsendable, as("agent-1"))).rejects.toThrow(
      "could not be cloned",
    );
    expect((await policy.decide(one, as("agent-1"))).outcome).toBe("pass");
  }, 60_000);

  // TEST_SCENARIO: a thread that grew past the memory it may keep while another question waits is kept for that question, and replaced once it has answered with none waiting.
  it("keeps a thread that grew while a question waits", async () => {
    const count = logged();
    const policy = await start({ threads: 1, keepBytes: 16 * 2 ** 20 });
    const first = policy.decide(slow, as("agent-1"));
    const second = policy.decide(one, as("agent-1"));
    await first;
    expect(count("tool_access.policy_thread_replaced")).toBe(0);
    await second;
    expect(count("tool_access.policy_thread_replaced")).toBe(1);
  }, 60_000);

  // TEST_SCENARIO: an owner alone uses every thread, so its questions do not wait for each other.
  it("lets an owner alone use every thread", async () => {
    const policy = await start({ waitMs: 1 });
    const answers = await Promise.all([
      policy.decide(slow, as("owner-alone")),
      policy.decide(slow, as("owner-alone")),
    ]);
    expect(answers.map((a) => a.outcome)).toEqual(["pass", "pass"]);
  }, 60_000);

  // TEST_SCENARIO: two owners keep both threads busy with slow questions; a third owner's question takes the next free thread, before their later ones.
  it("gives the free threads to the waiting owners in turn", async () => {
    const policy = await start();
    const answered: string[] = [];
    const ask = (question: typeof one, asker: string) =>
      policy.decide(question, as(asker)).then(() => answered.push(asker));
    await Promise.all([
      ...Array.from({ length: 4 }, () => ask(slow, "owner-a")),
      ...Array.from({ length: 4 }, () => ask(slow, "owner-b")),
      ask(one, "owner-c"),
    ]);
    expect(answered.indexOf("owner-c")).toBeLessThan(3);
  }, 60_000);

  // TEST_SCENARIO: a question that waits for a thread longer than its bound is refused.
  it("refuses a question that waits too long for a thread", async () => {
    const policy = await start({ threads: 1, limitMs: 300, waitMs: 100 });
    const first = policy.decide(slow, as("agent-1")).catch(() => "refused");
    await expect(policy.decide(one, as("agent-2"))).rejects.toThrow(
      "waited longer than 100 ms",
    );
    await first;
  }, 60_000);

  // TEST_SCENARIO: a policy module that does not load stops the start.
  it("stops the start when the policy does not load", async () => {
    const empty = await WebAssembly.compile(
      new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]),
    );
    await expect(
      startToolAccessPolicyInWorkers({
        entry,
        execArgv: ["--import", "tsx"],
        module: empty,
        threads: 1,
        limitMs: 1_000,
        waitMs: 1_000,
        memoryBytes: 2 ** 20,
        keepBytes: 2 ** 20,
      }),
    ).rejects.toThrow("did not start");
  }, 60_000);

  // TEST_SCENARIO: a thread that cannot be made, here for an option Node does not know, stops the start and is logged rather than thrown.
  it("stops the start when a thread cannot be made", async () => {
    const count = logged();
    await expect(start({ execArgv: ["--no-such-option"] })).rejects.toThrow(
      "did not start",
    );
    expect(count("tool_access.policy_thread_failed")).toBe(2);
  }, 60_000);
});
