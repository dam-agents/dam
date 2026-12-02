// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { agentTrpc } from "../../modules/agents/agent-trpc.js";
import { agentsKeys } from "../../modules/agents/api/queries.js";
import { relayBackoff } from "../../modules/agents/lib/relay-backoff.js";
import { queryClient } from "../../query-client.js";
import type { AgentView } from "../../types.js";

/**
 * TEST_OVERVIEW: The agent tRPC relay's reconnect delay. The api-server accepts the relay socket and then closes it while the agent is unreachable, and tRPC restarts its attempt count at every open. The delay must still grow across those accepted-then-closed sockets, must go back to an immediate reconnect once a connection has stayed up, and must be abandoned as soon as the agents list shows the agent running, because the chat opens its watch at that moment and waits on it. An agent the list keeps down keeps waiting out its grown delay.
 */
describe("relayBackoff", () => {
  // TEST_SCENARIO: each socket opens and closes at once, as the relay does for an unreachable agent; tRPC asks for attempt 0 every time, and the delay must still grow to the 30 s cap.
  it("backs off across sockets that open and close at once", () => {
    let t = 0;
    const backoff = relayBackoff(() => t);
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
    const backoff = relayBackoff(() => t);
    backoff.onOpen();
    backoff.onClose();
    expect(backoff.retryDelayMs(0)).toBe(2_000);
    backoff.onOpen();
    t += 60_000;
    backoff.onClose();
    expect(backoff.retryDelayMs(0)).toBe(0);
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
  sent: string[] = [];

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
    this.sent.push(data);
  }

  close(code = 1000): void {
    if (this.readyState === FakeSocket.CLOSED) return;
    this.readyState = FakeSocket.CLOSED;
    this.dispatchEvent(Object.assign(new Event("close"), { code }));
  }
}

vi.mock("../../auth.js", () => ({ getAccessToken: async () => "token" }));

const settle = () => new Promise((done) => setTimeout(done, 20));

function socketsOf(agentId: string): FakeSocket[] {
  return sockets.filter((socket) => socket.url.includes(agentId));
}

function setAgents(agents: { id: string; state: AgentView["state"] }[]): void {
  queryClient.setQueryData(agentsKeys.listWithChannels(), {
    list: agents as unknown as AgentView[],
    shared: [],
  });
}

function watch(agentId: string): () => void {
  const subscription = agentTrpc(agentId).sessions.watch.subscribe(undefined, {
    onData: () => {},
  });
  return () => subscription.unsubscribe();
}

describe("a relay waiting out a backoff", () => {
  beforeEach(() => {
    sockets.length = 0;
    vi.stubGlobal("WebSocket", FakeSocket);
  });
  afterEach(() => vi.unstubAllGlobals());

  // TEST_SCENARIO: the api-server accepts the relay, closes it while the agent is unreachable, and the relay waits out its first delay; the agents list then shows the agent running, and the watch the chat opens for it must reach the agent at once instead of after the wait.
  it("reconnects at once when the agents list shows the agent running", async () => {
    const agentId = "wake-1";
    setAgents([{ id: agentId, state: "hibernated" }]);
    const firstWatch = watch(agentId);
    await settle();
    expect(socketsOf(agentId)).toHaveLength(1);
    socketsOf(agentId)[0]!.close(1011);
    await settle();
    expect(socketsOf(agentId)).toHaveLength(1);

    setAgents([{ id: agentId, state: "running" }]);
    const secondWatch = watch(agentId);
    await settle();
    expect(socketsOf(agentId)).toHaveLength(2);

    firstWatch();
    secondWatch();
  });

  // TEST_SCENARIO: the same relay, but the agents list only ever shows the agent down; the relay must keep its growing delay and retry on it, not reconnect at every list read.
  it("keeps the grown delay while the agent stays down", async () => {
    const agentId = "unreachable-1";
    setAgents([{ id: agentId, state: "hibernated" }]);
    const stop = watch(agentId);
    await settle();
    expect(socketsOf(agentId)).toHaveLength(1);
    socketsOf(agentId)[0]!.close(1011);
    await settle();

    setAgents([{ id: agentId, state: "starting" }]);
    await new Promise((done) => setTimeout(done, 300));
    expect(socketsOf(agentId)).toHaveLength(1);

    await new Promise((done) => setTimeout(done, 2_000));
    expect(socketsOf(agentId)).toHaveLength(2);
    stop();
  });
});
