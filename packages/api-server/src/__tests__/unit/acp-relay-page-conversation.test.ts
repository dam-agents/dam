// TEST_OVERVIEW: only the Agent's owner starts a Page Conversation, and only under a key that names them. The api-server finds a page's conversation by its type and key, and both are what the client sent at `session/new`, so the relay checks them against the person signed in on the chat socket. A refused `session/new` gets an error with its id and never reaches the runtime. Every other `session/new` reaches the runtime as the client sent it.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import {
  pageConversationKey,
  pageConversationNameSchema,
  SessionType,
} from "api-server-api";
import type { AgentsRepository } from "../../modules/agents/infrastructure/agents-repository.js";
import type { ApprovalsRelayService } from "../../modules/approvals/compose.js";
import type { SessionPresence } from "../../apps/api-server/agent-proxies/session-presence.js";

const runtime = vi.hoisted(() => ({ port: 0 }));

vi.mock("../../modules/agents/infrastructure/k8s.js", async (original) => ({
  ...(await original<object>()),
  agentServiceAddress: () => `127.0.0.1:${String(runtime.port)}`,
}));

const { createAcpRelay } =
  await import("../../apps/api-server/agent-proxies/acp-relay.js");

const OWNER = "ada-sub";
const EDITOR = "ben-sub";
const MAIN = pageConversationNameSchema.parse("main");
const ADAS_KEY = pageConversationKey("a1", MAIN, OWNER);

const repo = {
  resolveIdentity: async (agentId: string) => ({ owner: OWNER, agentId }),
  ensureReady: async () => {},
  peekCached: () => null,
  patchAnnotation: async () => {},
} as unknown as AgentsRepository;

const approvals = {
  subscribeFrameInjects: () => () => {},
} as unknown as ApprovalsRelayService;

const presence = { acquire: () => () => {} } as unknown as SessionPresence;

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
});

async function listen(server: Server): Promise<number> {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => server.close());
  return (server.address() as { port: number }).port;
}

async function signedInAs(sub: string) {
  const upstream = createServer();
  const received: Record<string, unknown>[] = [];
  const upstreamWss = new WebSocketServer({ server: upstream });
  upstreamWss.on("connection", (ws) => {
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
      sub,
      email: null,
      surface: "ui",
      mayCall: () => true,
      marksSeen: true,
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
    replies: async (count: number) => {
      await vi.waitFor(() => expect(replies).toHaveLength(count));
      return replies;
    },
    received: async (count: number) => {
      await vi.waitFor(() => expect(received).toHaveLength(count));
      return received;
    },
  };
}

function newSession(id: number, platform: Record<string, unknown>) {
  return {
    jsonrpc: "2.0",
    id,
    method: "session/new",
    params: { cwd: ".", mcpServers: [], _meta: { platform } },
  };
}

const ping = { jsonrpc: "2.0", id: 99, method: "platform/ping" };

async function expectRefused(
  sub: string,
  platform: Record<string, unknown>,
): Promise<void> {
  const relay = await signedInAs(sub);
  relay.send(newSession(4, platform));
  relay.send(ping);

  const [reply] = await relay.replies(1);
  expect(reply).toMatchObject({ id: 4, error: { code: -32602 } });
  const received = await relay.received(1);
  expect(received.map((f) => f.method)).toEqual(["platform/ping"]);
}

describe("ACP relay: who may start a Page Conversation", () => {
  // TEST_SCENARIO: the owner's browser starts a page's conversation with its first message, under the key that names the owner; the runtime must get the frame, or the page could never chat.
  it("passes on the owner's session/new under their own key", async () => {
    const relay = await signedInAs(OWNER);
    const frame = newSession(4, {
      type: SessionType.PageConversation,
      threadTs: ADAS_KEY,
      customTitle: "Board · chat · main",
    });
    relay.send(frame);

    const [received] = await relay.received(1);
    expect(received).toEqual(frame);
  });

  // TEST_SCENARIO: an Agent Editor of a Shared Agent starts a Session with the type and the owner's key of a page's conversation. The page would find that Session and the owner would chat in it, under the editor's tool approval setting, so the runtime must never create it.
  it("refuses a person who is not the owner, also under the owner's key", async () => {
    await expectRefused(EDITOR, {
      type: SessionType.PageConversation,
      threadTs: ADAS_KEY,
    });
  });

  // TEST_SCENARIO: an editor starts a page's conversation under a key that names themselves. The page is the owner's, so only the owner chats there.
  it("refuses a person who is not the owner under their own key", async () => {
    await expectRefused(EDITOR, {
      type: SessionType.PageConversation,
      threadTs: pageConversationKey("a1", MAIN, EDITOR),
    });
  });

  // TEST_SCENARIO: the owner sends a key that names another person, so the Session would be filed as that person's conversation.
  it("refuses the owner under a key that names another person", async () => {
    await expectRefused(OWNER, {
      type: SessionType.PageConversation,
      threadTs: pageConversationKey("a1", MAIN, EDITOR),
    });
  });

  // TEST_SCENARIO: a Page Conversation with no key, or with one that `pageConversationKey` cannot have made, names no page and no owner, so it is refused.
  it.each([
    ["no key", {}],
    ["a key that does not parse", { threadTs: "page-conversation:a1:main" }],
    ["a key of a messenger thread", { threadTs: "C1:170.1" }],
  ])("refuses the owner with %s", async (_case, key) => {
    await expectRefused(OWNER, { type: SessionType.PageConversation, ...key });
  });

  // TEST_SCENARIO: an editor's own chat is not a Page Conversation, so the check must leave it alone.
  it("passes on another person's session/new of another type", async () => {
    const relay = await signedInAs(EDITOR);
    const frame = newSession(4, { type: SessionType.Regular });
    relay.send(frame);

    const [received] = await relay.received(1);
    expect(received).toEqual(frame);
  });
});
