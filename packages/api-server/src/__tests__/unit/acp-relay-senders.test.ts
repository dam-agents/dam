// TEST_OVERVIEW: the ACP relay names the person signed in on the chat socket as the Sender of every prompt, queue edit, rewrite and settings change, and as the answerer of every permission answer, replacing whatever the client claimed. Only the relay knows who is signed in, so the runtime trusts these stamps alone. Other frames reach the runtime as the client sent them. The runtime reads a binary frame as text, so the relay reads it the same way: a binary frame is stamped like a text frame. Read state is the owner's: a socket that does not mark seen never passes a mark-seen on, in either kind of frame.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type { AgentsRepository } from "../../modules/agents/infrastructure/agents-repository.js";
import type { ApprovalsRelayService } from "../../modules/approvals/compose.js";
import type { SessionPresence } from "../../apps/api-server/agent-proxies/session-presence.js";
import type { RelayActor } from "../../apps/api-server/agent-proxies/upgrade.js";

const runtime = vi.hoisted(() => ({ port: 0 }));

vi.mock("../../modules/agents/infrastructure/k8s.js", async (original) => ({
  ...(await original<object>()),
  agentServiceAddress: () => `127.0.0.1:${String(runtime.port)}`,
}));

const { createAcpRelay } =
  await import("../../apps/api-server/agent-proxies/acp-relay.js");

const repo = {
  resolveIdentity: async (agentId: string) => ({ owner: "owner-sub", agentId }),
  ensureReady: async () => {},
  peekCached: () => null,
  patchAnnotation: async () => {},
} as unknown as AgentsRepository;

const approvals = {
  subscribeFrameInjects: () => () => {},
  resolveAcpNativeFromInSession: async () => {},
} as unknown as ApprovalsRelayService;

const presence = { acquire: () => () => {} } as unknown as SessionPresence;

const signedIn: Pick<RelayActor, "sub" | "email"> = {
  sub: "person-sub",
  email: "person@example.com",
};

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
});

async function listen(server: Server): Promise<number> {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => server.close());
  return (server.address() as { port: number }).port;
}

async function world(
  person: Pick<RelayActor, "sub" | "email">,
  marksSeen = true,
) {
  const upstream = createServer();
  const received: Record<string, unknown>[] = [];
  const opened: string[] = [];
  const upstreamWss = new WebSocketServer({ server: upstream });
  upstreamWss.on("connection", (ws, req) => {
    opened.push(req.url ?? "");
    ws.on("message", (data) => {
      received.push(JSON.parse(String(data)) as Record<string, unknown>);
    });
  });
  closers.push(() => upstreamWss.close());
  runtime.port = await listen(upstream);

  const relay = createAcpRelay(
    "ns",
    repo,
    approvals,
    presence,
    async () => null,
  );
  const front = createServer();
  front.on("upgrade", (req, socket, head) => {
    relay.handleUpgrade(req, socket, head, "agent-1", {
      ...person,
      surface: "ui",
      mayCall: () => true,
      marksSeen,
      attached: () => {},
    });
  });
  const port = await listen(front);
  const client = new WebSocket(`ws://127.0.0.1:${String(port)}/`);
  closers.push(() => client.terminate());
  const replies: Record<string, unknown>[] = [];
  client.on("message", (data) => {
    replies.push(JSON.parse(String(data)) as Record<string, unknown>);
  });
  await new Promise<void>((res, rej) => {
    client.once("open", res);
    client.once("error", rej);
  });
  return {
    send: (frame: object) => client.send(JSON.stringify(frame)),
    sendBinary: (frame: object) =>
      client.send(Buffer.from(JSON.stringify(frame)), { binary: true }),
    replies: async (count: number) => {
      await vi.waitFor(() => expect(replies).toHaveLength(count));
      return replies;
    },
    received: async (count: number) => {
      await vi.waitFor(() => expect(received).toHaveLength(count));
      return received;
    },
    opened,
  };
}

describe("ACP relay: who sent a prompt and who answered", () => {
  // TEST_SCENARIO: a browser claims someone else sent its prompt; the runtime must get the person signed in on the socket, by their verified email, or the chat would name the wrong person.
  it("replaces a claimed Sender with the person signed in", async () => {
    const relay = await world(signedIn);
    relay.send({
      jsonrpc: "2.0",
      id: 3,
      method: "session/prompt",
      params: {
        sessionId: "s1",
        prompt: [{ type: "text", text: "hi" }],
        _meta: {
          platform: {
            promptId: "p1",
            sender: { sub: "owner-sub", email: "owner@example.com" },
          },
        },
      },
    });
    const [frame] = await relay.received(1);
    expect(frame?.params).toMatchObject({
      _meta: {
        platform: {
          promptId: "p1",
          sender: { sub: "person-sub", email: "person@example.com" },
        },
      },
    });
  });

  // TEST_SCENARIO: the owner allows a tool call from the chat; the answer must name them so the verdict line says who allowed it after a reload. The owner signed in with an API key has no email, so only the sub is stamped.
  it("stamps who answered a permission request", async () => {
    const relay = await world({ sub: "owner-sub", email: null });
    relay.send({
      jsonrpc: "2.0",
      id: 7,
      result: { outcome: { outcome: "selected", optionId: "allow" } },
    });
    const [frame] = await relay.received(1);
    expect(frame?.result).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
      _meta: { platform: { answeredBy: { sub: "owner-sub" } } },
    });
  });

  // TEST_SCENARIO: an editor changes the mode of the owner's page chat and claims the owner did. A page chat takes a settings change only from its owner, so every way to change a Session's settings must carry the person signed in.
  it("stamps the Sender of every settings change", async () => {
    const relay = await world(signedIn);
    const methods = [
      "session/set_mode",
      "session/set_model",
      "session/set_config_option",
      "_platform/session/configure",
      "_platform/session/pin_model",
    ];
    methods.forEach((method, id) => {
      relay.send({
        jsonrpc: "2.0",
        id,
        method,
        params: {
          sessionId: "s1",
          _meta: { platform: { sender: { sub: "owner-sub" } } },
        },
      });
    });
    const received = await relay.received(methods.length);
    for (const frame of received)
      expect(frame.params).toMatchObject({
        _meta: {
          platform: {
            sender: { sub: "person-sub", email: "person@example.com" },
          },
        },
      });
  });

  // TEST_SCENARIO: a frame that makes nobody a Sender, such as a cancel, must reach the runtime exactly as sent.
  it("passes other frames on unchanged", async () => {
    const relay = await world(signedIn);
    const cancel = {
      jsonrpc: "2.0",
      method: "session/cancel",
      params: { sessionId: "s1" },
    };
    relay.send(cancel);
    const [frame] = await relay.received(1);
    expect(frame).toEqual(cancel);
  });
});

describe("ACP relay: binary frames", () => {
  // TEST_SCENARIO: a person sends their prompt as a binary frame and claims the owner sent it. The runtime parses it like a text frame, so the relay must stamp the person here too, or the owner would see "You" on someone else's message.
  it("stamps the Sender of a binary prompt", async () => {
    const relay = await world(signedIn);
    relay.sendBinary({
      jsonrpc: "2.0",
      id: 3,
      method: "session/prompt",
      params: {
        sessionId: "s1",
        prompt: [{ type: "text", text: "hi" }],
        _meta: {
          platform: {
            promptId: "p1",
            sender: { sub: "owner-sub", email: "owner@example.com" },
          },
        },
      },
    });
    const [frame] = await relay.received(1);
    expect(frame?.params).toMatchObject({
      _meta: {
        platform: {
          sender: { sub: "person-sub", email: "person@example.com" },
        },
      },
    });
  });

  // TEST_SCENARIO: a person answers a permission request in a binary frame and claims the owner answered. The verdict line must name the person signed in.
  it("stamps who answered in a binary permission answer", async () => {
    const relay = await world(signedIn);
    relay.sendBinary({
      jsonrpc: "2.0",
      id: 7,
      result: {
        outcome: { outcome: "selected", optionId: "allow" },
        _meta: { platform: { answeredBy: { sub: "owner-sub" } } },
      },
    });
    const [frame] = await relay.received(1);
    expect(frame?.result).toMatchObject({
      _meta: {
        platform: {
          answeredBy: { sub: "person-sub", email: "person@example.com" },
        },
      },
    });
  });

  // TEST_SCENARIO: read state is the owner's. A socket that does not mark seen opens the runtime's chat with seen off, and its mark-seen in a binary frame gets the relay's own answer and never reaches the runtime, the same as in a text frame.
  it("answers a mark-seen itself on a socket that does not mark seen", async () => {
    const relay = await world(signedIn, false);
    relay.sendBinary({
      jsonrpc: "2.0",
      id: 9,
      method: "platform/markSeen",
      params: { sessionId: "s1" },
    });
    relay.send({
      jsonrpc: "2.0",
      method: "session/cancel",
      params: { sessionId: "s1" },
    });
    expect(await relay.replies(1)).toEqual([
      { jsonrpc: "2.0", id: 9, result: {} },
    ]);
    const received = await relay.received(1);
    expect(received.map((frame) => frame.method)).toEqual(["session/cancel"]);
    expect(relay.opened).toEqual(["/api/acp?seen=0"]);
  });

  // TEST_SCENARIO: the owner's socket marks seen: its mark-seen reaches the runtime, and the runtime's chat is opened as usual.
  it("passes the owner's mark-seen on to the runtime", async () => {
    const relay = await world(signedIn);
    const markSeen = {
      jsonrpc: "2.0",
      id: 9,
      method: "platform/markSeen",
      params: { sessionId: "s1" },
    };
    relay.send(markSeen);
    expect(await relay.received(1)).toEqual([markSeen]);
    expect(relay.opened).toEqual(["/api/acp"]);
  });
});
