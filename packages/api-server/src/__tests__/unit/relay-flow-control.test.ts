// TEST_OVERVIEW: a relay forwards every frame and watches the send queue of the socket it went to. A consumer that lags but keeps reading falls back under the high-water mark and keeps its socket; one that reads nothing for the whole stall window is closed on both sides with 1013 and one reason, so a stopped viewer or agent cannot grow the api-server's memory without bound.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type { AgentsRepository } from "../../modules/agents/infrastructure/agents-repository.js";
import type { ApprovalsRelayService } from "../../modules/approvals/compose.js";
import type { SessionPresence } from "../../apps/api-server/agent-proxies/session-presence.js";
import type { RelayActor } from "../../apps/api-server/agent-proxies/upgrade.js";
import type { SessionPair } from "api-server-api";
import type { FirePair } from "../../modules/harness-config/index.js";

const runtime = vi.hoisted(() => ({ port: 0 }));

vi.mock("../../modules/agents/infrastructure/k8s.js", async (original) => ({
  ...(await original<object>()),
  agentServiceAddress: () => `127.0.0.1:${String(runtime.port)}`,
}));

const { createWakeGatedRelay } =
  await import("../../apps/api-server/agent-proxies/wake-gated-relay.js");
const { createAcpRelay } =
  await import("../../apps/api-server/agent-proxies/acp-relay.js");

const WINDOW_MS = 30_000;
const POLL_MS = 1_000;
const ABOVE_MARK = 33 * 1024 * 1024;
const STALLED = { code: 1013, reason: "send queue full" };

const bufferedAmountOf = Object.getOwnPropertyDescriptor(
  WebSocket.prototype,
  "bufferedAmount",
)!.get!;

const attached: number[] = [];

const actor: RelayActor = {
  sub: "user-1",
  email: null,
  surface: "web",
  editor: null,
  attached: () => attached.push(1),
  opened: () => {},
};

const closers: (() => void)[] = [];

afterEach(() => {
  attached.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const close of closers.splice(0).reverse()) close();
});

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      closers.push(() => {
        server.closeAllConnections();
        server.close();
      });
      resolve((server.address() as { port: number }).port);
    });
  });
}

function stall(side: "viewer" | "agent", queue: () => number): void {
  vi.spyOn(WebSocket.prototype, "bufferedAmount", "get").mockImplementation(
    function (this: WebSocket) {
      const agentSide =
        (this as unknown as { _isServer?: boolean })._isServer === false;
      const watched = side === "agent" ? agentSide : !agentSide;
      return watched ? queue() : bufferedAmountOf.call(this);
    },
  );
}

async function settled(check: () => boolean, turns = 500) {
  for (let i = 0; i < turns; i++) {
    if (check()) return;
    await new Promise((r) => setImmediate(r));
  }
  throw new Error("timed out");
}

const closedWith = (ws: WebSocket) =>
  new Promise<{ code: number; reason: string }>((resolve) =>
    ws.once("close", (code, reason) =>
      resolve({ code, reason: reason.toString() }),
    ),
  );

async function fakeAgent() {
  const http = createServer((_req, res) => {
    res.writeHead(200);
    res.end();
  });
  const wss = new WebSocketServer({ server: http, perMessageDeflate: false });
  const sockets: WebSocket[] = [];
  const received: string[] = [];
  wss.on("connection", (ws) => {
    ws.on("error", () => {});
    ws.on("message", (d) => received.push(String(d)));
    sockets.push(ws);
  });
  closers.push(() => {
    for (const ws of wss.clients) ws.terminate();
    wss.close();
  });
  const port = await listen(http);
  return { port, base: `ws://127.0.0.1:${String(port)}`, sockets, received };
}

async function openClient(port: number) {
  const client = new WebSocket(`ws://127.0.0.1:${String(port)}/`);
  closers.push(() => client.terminate());
  await new Promise<void>((res, rej) => {
    client.once("open", res);
    client.once("error", rej);
  });
  return client;
}

async function sharedRelay(agentBase: string) {
  const relay = createWakeGatedRelay({
    name: "test",
    repo: {
      peekCached: () => null,
    } as unknown as Pick<AgentsRepository, "peekCached">,
    upstreamBase: () => agentBase,
    upstreamPath: () => "/upstream",
    ensureReady: async () => {},
    refuse: async () => null,
    holdPresence: { when: "none" },
    activity: null,
  });
  closers.push(() => relay.close());
  const server = createServer();
  server.on("upgrade", (req, socket, head) =>
    relay.handleUpgrade(req, socket, head, "agent-1", actor),
  );
  return openClient(await listen(server));
}

const acpRepo = {
  resolveIdentity: async (agentId: string) => ({ owner: "owner-1", agentId }),
  ensureReady: async () => {},
  peekCached: () => null,
  patchAnnotation: async () => {},
} as unknown as AgentsRepository;

const presence = { acquire: () => () => {} } as unknown as SessionPresence;

async function acpRelay(
  agent: Awaited<ReturnType<typeof fakeAgent>>,
  firePair: FirePair = async () => undefined,
  approvals: ApprovalsRelayService = {
    subscribeFrameInjects: () => () => {},
  } as unknown as ApprovalsRelayService,
  person: RelayActor = actor,
) {
  runtime.port = agent.port;
  const relay = createAcpRelay("ns", acpRepo, approvals, presence, firePair);
  closers.push(() => relay.close());
  const server = createServer();
  server.on("upgrade", (req, socket, head) =>
    relay.handleUpgrade(req, socket, head, "agent-1", person),
  );
  return openClient(await listen(server));
}

function fakeTimers() {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
}

describe("a relay whose peer stops reading", () => {
  // TEST_SCENARIO: a viewer that stops reading, as a laptop suspending its tab does, makes the frames the agent sends queue in the api-server. The relay keeps forwarding, and closes the viewer and the agent's side with 1013 and one reason once the viewer has read nothing for the whole stall window — not one frame sooner.
  it("closes a relay whose viewer stops reading, on both sides", async () => {
    const agent = await fakeAgent();
    const client = await sharedRelay(agent.base);
    await settled(() => agent.sockets.length === 1);
    const agentSocket = agent.sockets[0]!;
    const frames: string[] = [];
    client.on("message", (d) => frames.push(String(d)));

    fakeTimers();
    stall("viewer", () => ABOVE_MARK);
    agentSocket.send("frame");
    await settled(() => frames.length === 1);
    vi.advanceTimersByTime(WINDOW_MS - POLL_MS);
    expect(client.readyState).toBe(WebSocket.OPEN);

    const viewerClosed = closedWith(client);
    const agentClosed = closedWith(agentSocket);
    vi.advanceTimersByTime(WINDOW_MS);
    expect(await viewerClosed).toEqual(STALLED);
    expect(await agentClosed).toEqual(STALLED);
  });

  // TEST_SCENARIO: the same holds the other way: an agent that stops reading, as one whose event loop is blocked does, queues the viewer's frames in the api-server, and the relay closes the viewer and the agent's side with 1013 and one reason once the window passes.
  it("closes a relay whose agent stops reading, on both sides", async () => {
    const agent = await fakeAgent();
    const client = await sharedRelay(agent.base);
    await settled(() => agent.sockets.length === 1);
    const agentSocket = agent.sockets[0]!;

    fakeTimers();
    stall("agent", () => ABOVE_MARK);
    client.send("frame");
    await settled(() => agent.received.length === 1);
    vi.advanceTimersByTime(WINDOW_MS - POLL_MS);
    expect(client.readyState).toBe(WebSocket.OPEN);

    const viewerClosed = closedWith(client);
    const agentClosed = closedWith(agentSocket);
    vi.advanceTimersByTime(WINDOW_MS);
    expect(await viewerClosed).toEqual(STALLED);
    expect(await agentClosed).toEqual(STALLED);
  });

  // TEST_SCENARIO: a viewer that lags behind a busy agent, such as a throttled tab, holds more than the mark for a while but keeps reading. Once its queue falls back under the mark the watch ends, and it keeps its socket however long the session runs afterwards.
  it("keeps a relay whose viewer drains slowly", async () => {
    const agent = await fakeAgent();
    const client = await sharedRelay(agent.base);
    await settled(() => agent.sockets.length === 1);
    const agentSocket = agent.sockets[0]!;
    const frames: string[] = [];
    client.on("message", (d) => frames.push(String(d)));

    fakeTimers();
    let queue = ABOVE_MARK;
    stall("viewer", () => queue);
    agentSocket.send("frame");
    await settled(() => frames.length === 1);
    vi.advanceTimersByTime(WINDOW_MS - POLL_MS);

    queue = 1024 * 1024;
    vi.advanceTimersByTime(POLL_MS);
    vi.advanceTimersByTime(WINDOW_MS * 2);

    expect(client.readyState).toBe(WebSocket.OPEN);
    expect(agentSocket.readyState).toBe(WebSocket.OPEN);
  });

  // TEST_SCENARIO: a chat that stops reading makes the runtime's frames queue in the api-server. The chat relay closes the viewer and the runtime's side with 1013 and one reason once the chat has read nothing for the whole stall window.
  it("closes the chat relay whose viewer stops reading", async () => {
    const agent = await fakeAgent();
    const client = await acpRelay(agent);
    await settled(() => attached.length === 1);
    const agentSocket = agent.sockets[0]!;
    const frames: string[] = [];
    client.on("message", (d) => frames.push(String(d)));

    fakeTimers();
    stall("viewer", () => ABOVE_MARK);
    agentSocket.send(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: "s1", update: { sessionUpdate: "plan" } },
      }),
    );
    await settled(() => frames.length === 1);
    vi.advanceTimersByTime(WINDOW_MS - POLL_MS);
    expect(client.readyState).toBe(WebSocket.OPEN);

    const viewerClosed = closedWith(client);
    const agentClosed = closedWith(agentSocket);
    vi.advanceTimersByTime(WINDOW_MS);
    expect(await viewerClosed).toEqual(STALLED);
    expect(await agentClosed).toEqual(STALLED);
  });

  // TEST_SCENARIO: a runtime that stops reading, as one mid-replay can, queues the chat's frames in the api-server. The chat relay closes the viewer and the runtime's side with 1013 and one reason once the window passes.
  it("closes the chat relay whose runtime stops reading", async () => {
    const agent = await fakeAgent();
    const client = await acpRelay(agent);
    await settled(() => attached.length === 1);
    const agentSocket = agent.sockets[0]!;

    fakeTimers();
    stall("agent", () => ABOVE_MARK);
    client.send(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "session/load",
        params: { sessionId: "s1" },
      }),
    );
    await settled(() => agent.received.length === 1);
    vi.advanceTimersByTime(WINDOW_MS - POLL_MS);
    expect(client.readyState).toBe(WebSocket.OPEN);

    const viewerClosed = closedWith(client);
    const agentClosed = closedWith(agentSocket);
    vi.advanceTimersByTime(WINDOW_MS);
    expect(await viewerClosed).toEqual(STALLED);
    expect(await agentClosed).toEqual(STALLED);
  });
});

describe("a permission answer the chat relay mirrors", () => {
  const asking = JSON.stringify({
    jsonrpc: "2.0",
    id: 9,
    method: "session/request_permission",
    params: { sessionId: "s1", toolCall: { toolCallId: "tc1" } },
  });
  const answer = JSON.stringify({
    jsonrpc: "2.0",
    id: 9,
    result: { outcome: { outcome: "selected", optionId: "a" } },
  });

  function approvalsRecorder() {
    const answered: unknown[] = [];
    return {
      answered,
      approvals: {
        subscribeFrameInjects: () => () => {},
        recordAcpNativePending: async () => true,
        resolveAcpNativeFromInSession: async (...args: unknown[]) => {
          answered.push(args);
        },
      } as unknown as ApprovalsRelayService,
    };
  }

  // TEST_SCENARIO: the runtime asks for permission and the person answers, so the runtime gets the answer before the approval row is marked decided; otherwise a prompt the runtime never saw would show as answered.
  it("records an answer the runtime received", async () => {
    const agent = await fakeAgent();
    const { answered, approvals } = approvalsRecorder();
    const client = await acpRelay(agent, async () => undefined, approvals);
    await settled(() => attached.length === 1);
    const agentSocket = agent.sockets[0]!;
    const frames: string[] = [];
    client.on("message", (d) => frames.push(String(d)));

    agentSocket.send(asking);
    await settled(() => frames.length === 1);
    client.send(answer);
    await settled(() => agent.received.length === 1);
    await settled(() => answered.length === 1);
  });

  // TEST_SCENARIO: an answer that queues behind a held frame the relay could not send, because the runtime's socket left first, never reached the runtime. The approval row stays unanswered, so the prompt is not shown as decided.
  it("records nothing for an answer the runtime never got", async () => {
    const agent = await fakeAgent();
    const { answered, approvals } = approvalsRecorder();
    const waiting: (() => void)[] = [];
    const firePair = () =>
      new Promise<SessionPair | null>((resolve) =>
        waiting.push(() => resolve(null)),
      );
    const client = await acpRelay(agent, firePair as FirePair, approvals, {
      ...actor,
      editor: {
        email: "editor@example.com",
        ownerSub: "owner-1",
        permissions: [],
      },
    });
    await settled(() => attached.length === 1);
    const agentSocket = agent.sockets[0]!;
    const frames: string[] = [];
    client.on("message", (d) => frames.push(String(d)));

    agentSocket.send(asking);
    await settled(() => frames.length === 1);
    client.send(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "session/new",
        params: { cwd: "." },
      }),
    );
    client.send(answer);
    client.send(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 77,
        method: "platform/markSeen",
        params: { sessionId: "s1" },
      }),
    );
    await settled(() => frames.length === 2);
    agentSocket.close();
    await settled(() => client.readyState === WebSocket.CLOSED);
    for (const go of waiting) go();
    await new Promise((r) => setTimeout(r, 50));

    expect(answered).toEqual([]);
  });
});
