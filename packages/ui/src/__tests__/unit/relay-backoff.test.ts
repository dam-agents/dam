// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { agentTrpc } from "../../modules/agents/agent-trpc.js";
import { agentsKeys } from "../../modules/agents/api/queries.js";
import { relayBackoff } from "../../modules/agents/lib/relay-backoff.js";
import { queryClient } from "../../query-client.js";
import type { AgentView } from "../../types.js";

/**
 * TEST_OVERVIEW: The agent tRPC relay's reconnect delay. The api-server accepts the relay socket and then closes it while the agent is unreachable, and tRPC restarts its attempt count at every open. The delay must still grow across those accepted-then-closed sockets, and must go back to an immediate reconnect once a connection has stayed up. While the agents list shows the agent coming up, the same delay must be capped at a second, because the agent answers within seconds of the wake and the chat's watch waits on the retry. A watch opened before the wake must keep working after it.
 */
describe("relayBackoff", () => {
  // TEST_SCENARIO: each socket opens and closes at once, as the relay does for an unreachable agent; tRPC asks for attempt 0 every time, and the delay must still grow to the 30 s cap.
  it("backs off across sockets that open and close at once", () => {
    let t = 0;
    const backoff = relayBackoff({ now: () => t });
    const delays = Array.from({ length: 7 }, () => {
      backoff.onOpen();
      t += 50;
      backoff.onClose();
      const delay = backoff.retryDelayMs(0);
      t += delay;
      return delay;
    });
    expect(delays).toEqual([
      2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000,
    ]);
  });

  // TEST_SCENARIO: a connection that stayed up is healthy, so its close reconnects immediately as before, even after a run of churn.
  it("resets after a stable connection", () => {
    let t = 0;
    const backoff = relayBackoff({ now: () => t });
    backoff.onOpen();
    backoff.onClose();
    expect(backoff.retryDelayMs(0)).toBe(2_000);
    backoff.onOpen();
    t += 60_000;
    backoff.onClose();
    expect(backoff.retryDelayMs(0)).toBe(0);
  });

  // TEST_SCENARIO: the agent is coming up, so every retry waits a second at most, however many sockets the api-server accepted and closed before; an agent that stops waking keeps the grown delay.
  it("caps the delay while the agent comes up", () => {
    let t = 0;
    let waking = true;
    const backoff = relayBackoff({ now: () => t, waking: () => waking });
    const delays = Array.from({ length: 4 }, () => {
      backoff.onOpen();
      t += 50;
      backoff.onClose();
      const delay = backoff.retryDelayMs(0);
      t += delay;
      return delay;
    });
    expect(delays).toEqual([1_000, 1_000, 1_000, 1_000]);
    waking = false;
    expect(backoff.retryDelayMs(0)).toBe(16_000);
  });
});

const sockets: FakeSocket[] = [];

class FakeSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readyState = FakeSocket.CONNECTING;
  binaryType = "arraybuffer";
  readonly sent: { id?: number; method?: string }[] = [];

  constructor(readonly url: string) {
    super();
    sockets.push(this);
    setTimeout(() => {
      if (this.readyState !== FakeSocket.CONNECTING) return;
      this.readyState = FakeSocket.OPEN;
      this.dispatchEvent(new Event("open"));
    }, 0);
  }

  send(data: string): void {
    if (data === "PING") {
      this.receive("PONG");
      return;
    }
    const parsed = JSON.parse(data) as { id?: number; method?: string }[];
    this.sent.push(...(Array.isArray(parsed) ? parsed : [parsed]));
  }

  receive(data: unknown): void {
    const payload = typeof data === "string" ? data : JSON.stringify(data);
    this.dispatchEvent(Object.assign(new Event("message"), { data: payload }));
  }

  close(code = 1000): void {
    if (this.readyState === FakeSocket.CLOSED) return;
    this.readyState = FakeSocket.CLOSED;
    this.dispatchEvent(Object.assign(new Event("close"), { code }));
  }

  serverClose(code: number): void {
    this.close(code);
  }
}

vi.mock("../../auth.js", () => ({ getAccessToken: async () => "token" }));

function socketsOf(agentId: string): FakeSocket[] {
  return sockets.filter((socket) => socket.url.includes(agentId));
}

function setAgents(agents: { id: string; state: AgentView["state"] }[]): void {
  queryClient.setQueryData(agentsKeys.listWithChannels(), {
    list: agents as unknown as AgentView[],
    shared: [],
  });
}

function watch(agentId: string, onData: (data: unknown) => void = () => {}) {
  const subscription = agentTrpc(agentId).sessions.watch.subscribe(undefined, {
    onData,
  });
  return () => subscription.unsubscribe();
}

const tick = () => vi.advanceTimersByTimeAsync(1);

describe("a relay reconnecting", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sockets.length = 0;
    vi.stubGlobal("WebSocket", FakeSocket);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  // TEST_SCENARIO: the api-server accepts the relay and closes it while the agent is still starting, again and again; each retry must come within a second, not after a grown delay of 2 s or more.
  it("retries within a second while the agent comes up", async () => {
    const agentId = "waking-1";
    setAgents([{ id: agentId, state: "starting" }]);
    const stop = watch(agentId);
    await tick();
    expect(socketsOf(agentId)).toHaveLength(1);

    for (const expected of [2, 3, 4]) {
      const current = socketsOf(agentId);
      current[current.length - 1]!.serverClose(1011);
      await vi.advanceTimersByTimeAsync(1_000);
      await tick();
      expect(socketsOf(agentId)).toHaveLength(expected);
    }
    stop();
  });

  // TEST_SCENARIO: no wake is in progress, so the relay is backing off an agent that is down for its own reason; its delay must grow 2 s then 4 s, not retry every second.
  it.each([
    ["hibernated", "hibernated" as AgentView["state"]],
    ["unknown", null],
  ])("keeps the growing delay while the agent is %s", async (_label, state) => {
    const agentId = `down-${_label}`;
    setAgents(state === null ? [] : [{ id: agentId, state }]);
    const stop = watch(agentId);
    await tick();
    expect(socketsOf(agentId)).toHaveLength(1);

    socketsOf(agentId)[0]!.serverClose(1011);
    await vi.advanceTimersByTimeAsync(1_900);
    expect(socketsOf(agentId)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(100);
    await tick();
    expect(socketsOf(agentId)).toHaveLength(2);

    socketsOf(agentId)[1]!.serverClose(1011);
    await vi.advanceTimersByTimeAsync(3_900);
    expect(socketsOf(agentId)).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(100);
    await tick();
    expect(socketsOf(agentId)).toHaveLength(3);
    stop();
  });

  // TEST_SCENARIO: the chat's watch was open before the wake and the socket closed under it; the retry must carry that same subscription, so the data the agent answers after it is up reaches the caller without subscribing again.
  it("keeps an open subscription across the wake", async () => {
    const agentId = "watch-1";
    setAgents([{ id: agentId, state: "starting" }]);
    const received: unknown[] = [];
    const stop = watch(agentId, (data) => received.push(data));
    await tick();

    const first = socketsOf(agentId)[0]!;
    const firstRequest = first.sent.find(
      (frame) => frame.method === "subscription",
    )!;
    first.receive({ id: firstRequest.id, result: { type: "started" } });
    await tick();

    first.serverClose(1011);
    await vi.advanceTimersByTimeAsync(1_000);
    await tick();
    const retried = socketsOf(agentId)[1]!;
    const retriedRequest = retried.sent.find(
      (frame) => frame.method === "subscription",
    )!;
    retried.receive({ id: retriedRequest.id, result: { type: "started" } });
    retried.receive({
      id: retriedRequest.id,
      result: { type: "data", data: { hello: 1 } },
    });
    await tick();

    expect(received).toEqual([{ hello: 1 }]);
    stop();
  });

  // TEST_SCENARIO: four churn closes have grown the delay to 16 s and the agents list flips from starting to running just before the api-server rejects the next attempt; the retries must stay at a second while the wake may still be landing, the watch must receive what the agent answers, and once the grace is over and the agent is still unreachable the grown delay is back.
  it("retries within a second right after the agent stops coming up", async () => {
    const agentId = "flip-1";
    setAgents([{ id: agentId, state: "starting" }]);
    const received: unknown[] = [];
    const stop = watch(agentId, (data) => received.push(data));
    await tick();

    for (const expected of [2, 3, 4]) {
      const current = socketsOf(agentId);
      current[current.length - 1]!.serverClose(1011);
      await vi.advanceTimersByTimeAsync(1_000);
      await tick();
      expect(socketsOf(agentId)).toHaveLength(expected);
    }

    const flippedAt = Date.now();
    setAgents([{ id: agentId, state: "running" }]);
    const opened = socketsOf(agentId);
    opened[opened.length - 1]!.serverClose(1011);
    await vi.advanceTimersByTimeAsync(1_000);
    await tick();
    expect(socketsOf(agentId)).toHaveLength(5);

    const retried = socketsOf(agentId)[4]!;
    const request = retried.sent.find(
      (frame) => frame.method === "subscription",
    )!;
    retried.receive({ id: request.id, result: { type: "started" } });
    retried.receive({
      id: request.id,
      result: { type: "data", data: { hello: 2 } },
    });
    await tick();
    expect(received).toEqual([{ hello: 2 }]);

    while (Date.now() < flippedAt + 28_000) {
      const current = socketsOf(agentId);
      current[current.length - 1]!.serverClose(1011);
      await vi.advanceTimersByTimeAsync(1_000);
      await tick();
      expect(socketsOf(agentId)).toHaveLength(current.length + 1);
    }

    const reached = socketsOf(agentId).length;
    await vi.advanceTimersByTimeAsync(4_000);
    socketsOf(agentId)[reached - 1]!.serverClose(1011);
    await vi.advanceTimersByTimeAsync(2_000);
    await tick();
    expect(socketsOf(agentId)).toHaveLength(reached);
    stop();
  });
});
