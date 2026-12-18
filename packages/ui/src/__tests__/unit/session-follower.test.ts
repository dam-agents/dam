// @vitest-environment happy-dom
// TEST_OVERVIEW: A page's conversation is followed outside the chat view, over one connection the page frame's followers share, built from the chat's own load, projection, prompt delivery and Send Records. A follower shows its Session's reply live and nothing of another Session, catches up by the Address of its last whole line after the socket drops without drawing the reply twice, starts a Session with its first send from the platform metadata the server chose, sends a prompt the runtime runs once also across a reconnect, reports a prompt the runtime refuses as failed and never sends it again, stops a turn without emptying the queue, pages back through older history, and reports a waiting approval it never answers. A page holds at most eight followers, on one socket that closes with the last of them.
import type { ClientConnection } from "@agentclientprotocol/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { withCloseRace } from "../../modules/acp/close-race.js";
import type { FrameMeta, UpdateHandler } from "../../modules/acp/types.js";
import {
  diffPageEvents,
  pageEvents,
} from "../../modules/artifacts/lib/page-events.js";
import {
  createPageFollowers,
  type PageFollowers,
} from "../../modules/artifacts/lib/page-followers.js";
import { draftKey } from "../../modules/sessions/lib/draft-key.js";
import type {
  FollowerSnapshot,
  FollowTarget,
  SessionFollower,
} from "../../modules/sessions/lib/session-follower.js";
import {
  readUndelivered,
  SENDING_REASON,
} from "../../modules/sessions/lib/undelivered-store.js";

interface Call {
  method: string;
  params: Record<string, unknown>;
  socket: FakeSocket;
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
}

interface FakeSocket {
  ws: WebSocket;
  emit: (update: unknown, sessionId: string, frame?: FrameMeta) => void;
  ask: (sessionId: string, toolCallId: string) => void;
  drop: (code?: number) => void;
}

interface Pending {
  sessionId: string;
  toolCallId: string;
}

const h = vi.hoisted(() => ({
  sockets: [] as FakeSocket[],
  calls: [] as Call[],
  notified: [] as { method: string; params: unknown }[],
  answer: null as null | ((call: Call) => boolean),
  pending: [] as Pending[],
  listeners: new Set<(state: unknown, previous: unknown) => void>(),
  dropped: 0,
  refuseOpen: false,
}));

const storeState = () => ({
  pendingPermissions: h.pending,
  dismissPendingPermission: (toolCallId: string) =>
    setPending(h.pending.filter((p) => p.toolCallId !== toolCallId)),
  dropPermissionsFromClosedChannels: () => {
    h.dropped += 1;
  },
});

function setPending(next: Pending[]) {
  const previous = storeState();
  h.pending = next;
  const state = storeState();
  for (const listener of [...h.listeners]) listener(state, previous);
}

vi.mock("../../store.js", () => ({
  useStore: {
    getState: () => storeState(),
    subscribe: (listener: (state: unknown, previous: unknown) => void) => {
      h.listeners.add(listener);
      return () => h.listeners.delete(listener);
    },
  },
}));
vi.mock("../../query-client.js", () => ({
  queryClient: { invalidateQueries: async () => {} },
}));
vi.mock("../../modules/sessions/api/session-pair.js", () => ({
  harnessOfSession: () => undefined,
}));
vi.mock("../../modules/files/api/queries.js", () => ({
  uploadMessageAttachment: async () => ({ absolutePath: "/tmp/x" }),
}));
vi.mock("../../modules/acp/acp.js", () => ({
  openInitializedConnection: async (
    _agentId: string,
    onUpdate: UpdateHandler,
    opts?: {
      onPermission?: (request: {
        sessionId: string;
        toolCallId: string;
      }) => void;
    },
  ) => {
    if (h.refuseOpen) throw new Error("agent not ready");
    let closeCode: number | null = null;
    let markClosed!: () => void;
    const closed = new Promise<void>((resolve) => {
      markClosed = resolve;
    });
    const abort = new AbortController();
    const ws = Object.assign(new EventTarget(), {
      readyState: 1,
      close(code = 1000) {
        if (ws.readyState === 3) return;
        ws.readyState = 3;
        closeCode = code;
        abort.abort();
        markClosed();
        ws.dispatchEvent(Object.assign(new Event("close"), { code }));
      },
    });
    const socket: FakeSocket = {
      ws: ws as unknown as WebSocket,
      emit: (update, sessionId, frame) =>
        onUpdate(update as never, sessionId, frame),
      ask: (sessionId, toolCallId) => {
        setPending([...h.pending, { sessionId, toolCallId }]);
        opts?.onPermission?.({ sessionId, toolCallId });
      },
      drop: (code = 1006) => ws.close(code),
    };
    const raw = {
      agent: {
        request: (method: string, params: Record<string, unknown>) =>
          new Promise((resolve, reject) => {
            const call = { method, params, socket, resolve, reject };
            h.calls.push(call);
            if (!h.answer?.(call)) answerByDefault(call);
          }),
        notify: async (method: string, params: unknown) => {
          h.notified.push({ method, params });
        },
      },
      closed,
      signal: abort.signal,
    } as unknown as ClientConnection;
    h.sockets.push(socket);
    return {
      connection: withCloseRace(
        raw,
        () => null,
        () => closeCode,
      ),
      ws,
      forksSessions: false,
    };
  },
}));

function answerByDefault(call: Call) {
  if (call.method === "session/load") call.resolve({});
  else if (call.method === "session/new") call.resolve({ sessionId: "s-new" });
}

const loadTokenOf = (call: Call) =>
  (call.params._meta as { platform: { loadToken: string } }).platform.loadToken;
const platformOf = (call: Call) =>
  (call.params._meta as { platform: Record<string, unknown> }).platform;
const callsOf = (method: string) => h.calls.filter((c) => c.method === method);
async function flush(ms = 0) {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

const turnStarted = (sessionId: string, promptId?: string) => ({
  sessionUpdate: "platform_turn_started",
  sessionId,
  ...(promptId !== undefined && { promptId }),
});

const accepted = (sessionId: string, promptId: string, queued: boolean) => ({
  sessionUpdate: "platform_prompt_accepted",
  sessionId,
  promptId,
  queued,
});

const chunk = (
  kind: "user_message_chunk" | "agent_message_chunk" | "agent_thought_chunk",
  text: string,
  messageId?: string,
) => ({
  sessionUpdate: kind,
  content: { type: "text", text },
  ...(messageId !== undefined && { messageId }),
});

let followers: PageFollowers;
let snapshots: FollowerSnapshot[];

function follow(target: FollowTarget): SessionFollower {
  const started = followers.follow(target, (s) => snapshots.push(s));
  if (!started.ok) throw new Error(started.reason);
  return started.follower;
}

function lastOf<T>(items: readonly T[]): T {
  const last = items[items.length - 1];
  if (last === undefined) throw new Error("expected an item");
  return last;
}

const agentTexts = (snapshot: FollowerSnapshot) =>
  pageEvents(snapshot)
    .messages.filter((m) => m.role === "agent")
    .map((m) => m.text);

beforeEach(() => {
  vi.useFakeTimers();
  h.sockets = [];
  h.calls = [];
  h.notified = [];
  h.answer = null;
  h.pending = [];
  h.listeners.clear();
  h.dropped = 0;
  h.refuseOpen = false;
  localStorage.clear();
  followers = createPageFollowers();
  snapshots = [];
});

afterEach(() => {
  followers.closeAll();
  vi.useRealTimers();
});

describe("following a Session", () => {
  // TEST_SCENARIO: the follower loads its Session with the chat's metadata and then shows its reply as the agent writes it; frames of another Session on the same connection, as of the chat beside the page, never reach it.
  it("shows its Session's reply live and nothing of another Session", async () => {
    const follower = follow({ agentId: "agent", sessionId: "s1" });
    await follower.ready;
    const [load] = callsOf("session/load");
    expect(load!.params.sessionId).toBe("s1");
    expect(platformOf(load!)).toStrictEqual({
      tail: true,
      loadToken: loadTokenOf(load!),
      ownEchoes: true,
    });
    const socket = h.sockets[0]!;
    socket.emit(chunk("user_message_chunk", "Hi", "p1"), "s1");
    socket.emit(
      { sessionUpdate: "platform_turn_started", sessionId: "s1" },
      "s1",
    );
    socket.emit(chunk("agent_message_chunk", "Hel"), "s1", { turnId: "p1" });
    socket.emit(chunk("agent_message_chunk", "Other chat"), "s2");
    socket.emit(chunk("agent_message_chunk", "lo"), "s1", { turnId: "p1" });
    const now = follower.snapshot();
    expect(agentTexts(now)).toEqual(["Hello"]);
    expect(pageEvents(now).state).toBe("working");
    expect(snapshots[snapshots.length - 1]).toBe(now);
  });

  // TEST_SCENARIO: the socket drops while a reply streams; the follower comes back with the chat's backoff, loads again from the Address of its last whole line, and shows the reply once, under the id it had.
  it("catches up after a dropped socket without the reply twice", async () => {
    const address = { epoch: "e1", position: 2 };
    h.answer = (call) => {
      if (call.method !== "session/load") return false;
      const token = loadTokenOf(call);
      const since = platformOf(call).since;
      if (since === undefined) {
        call.socket.emit(chunk("user_message_chunk", "Hi", "p1"), "s1", {
          replayFor: token,
          address: { epoch: "e1", position: 1 },
        });
        call.socket.emit(
          {
            sessionUpdate: "platform_turn_started",
            sessionId: "s1",
            turnId: "p1",
          },
          "s1",
          { replayFor: token, address },
        );
        call.socket.emit(chunk("agent_message_chunk", "Hel"), "s1", {
          replayFor: token,
          turnId: "p1",
        });
      } else {
        expect(since).toEqual(address);
        call.socket.emit(chunk("agent_message_chunk", "Hello, Ada"), "s1", {
          replayFor: token,
          turnId: "p1",
        });
      }
      call.resolve({
        _meta: { platform: { turn: { inFlight: true }, address } },
      });
      return true;
    };
    const follower = follow({ agentId: "agent", sessionId: "s1" });
    await follower.ready;
    h.sockets[0]!.emit(chunk("agent_message_chunk", "lo"), "s1", {
      turnId: "p1",
    });
    expect(agentTexts(follower.snapshot())).toEqual(["Hello"]);
    const replyId = lastOf(pageEvents(follower.snapshot()).messages).id;

    h.sockets[0]!.drop();
    expect(follower.snapshot().status).toBe("reconnecting");
    await flush(1_000);
    expect(h.sockets).toHaveLength(2);
    expect(callsOf("session/load")).toHaveLength(2);

    const after = pageEvents(follower.snapshot());
    expect(after.messages.map((m) => [m.role, m.text])).toEqual([
      ["user", "Hi"],
      ["agent", "Hello, Ada"],
    ]);
    expect(lastOf(after.messages).id).toBe(replyId);
    expect(after.state).toBe("working");
    expect(h.dropped).toBeGreaterThan(0);
  });
});

describe("when the agent cannot be reached", () => {
  // TEST_SCENARIO: while the socket is down the page keeps the reply as it was, still streaming; once the chat's backoff has run out the follower fails, closes the reply, and the page's state says so; a socket that comes back later loads the Session again.
  it("keeps the reply while reconnecting and fails when the backoff runs out", async () => {
    h.answer = (call) => {
      if (call.method !== "session/load") return false;
      call.resolve({ _meta: { platform: { turn: { inFlight: true } } } });
      return true;
    };
    const follower = follow({ agentId: "agent", sessionId: "s1" });
    await follower.ready;
    h.sockets[0]!.emit(chunk("agent_message_chunk", "halfway"), "s1");
    h.refuseOpen = true;
    h.sockets[0]!.drop();
    await flush(1_000 + 2_000 + 5_000 + 10_000 + 20_000);
    expect(follower.snapshot().status).toBe("reconnecting");
    expect(lastOf(pageEvents(follower.snapshot()).messages).streaming).toBe(
      true,
    );
    await flush(30_000);
    expect(follower.snapshot().status).toBe("failed");
    const failed = pageEvents(follower.snapshot());
    expect(failed.state).toBe("failed");
    expect(lastOf(failed.messages).streaming).toBe(false);
    h.refuseOpen = false;
    await flush(30_000);
    expect(follower.snapshot().status).toBe("live");
  });

  // TEST_SCENARIO: a load the runtime refuses for good, as for a deleted Session, is tried again with the backoff only so often, then the follower fails instead of asking forever.
  it("stops asking for a Session that does not load", async () => {
    h.answer = (call) => {
      if (call.method !== "session/load") return false;
      call.reject(new Error("Resource not found"));
      return true;
    };
    const follower = follow({ agentId: "agent", sessionId: "s1" });
    await expect(follower.ready).rejects.toThrow("Resource not found");
    await flush(120_000);
    expect(follower.snapshot().status).toBe("failed");
    expect(pageEvents(follower.snapshot()).state).toBe("failed");
    const loads = callsOf("session/load").length;
    await flush(120_000);
    expect(callsOf("session/load")).toHaveLength(loads);
  });
});

describe("a conversation with no Session yet", () => {
  const platform = {
    type: "page_conversation",
    threadTs: "page-conversation:art-1:main:owner",
    customTitle: "Report · main",
    harness: "claude-code",
    model: "claude-sonnet",
    follows: "channel",
  };

  // TEST_SCENARIO: before its first send the conversation is empty and idle, Stop does nothing and there is no older history; two quick sends open one Session, from the server's metadata as it is with the chat's mode and no chat default of its own, and prompt it in order, each with its own prompt id and Send Record until the runtime accepts it.
  it("starts one Session for two quick first sends", async () => {
    const follower = follow({
      agentId: "agent",
      sessionId: null,
      start: { platform },
    });
    await follower.ready;
    expect(follower.snapshot().status).toBe("unstarted");
    expect(pageEvents(follower.snapshot())).toEqual({
      messages: [],
      steps: [],
      older: null,
      queue: [],
      state: "idle",
    });
    await follower.stop();
    await expect(follower.loadOlder("c1")).resolves.toEqual([]);
    expect(h.calls).toEqual([]);

    const first = follower.send("one");
    const second = follower.send("two");
    await flush();
    const starts = callsOf("session/new");
    expect(starts).toHaveLength(1);
    expect(platformOf(starts[0]!)).toStrictEqual({ mode: "chat", ...platform });
    const prompts = callsOf("session/prompt");
    expect(prompts.map((c) => [c.params.sessionId, c.params.prompt])).toEqual([
      ["s-new", [{ type: "text", text: "one" }]],
      ["s-new", [{ type: "text", text: "two" }]],
    ]);
    const ids = prompts.map((c) => platformOf(c).promptId as string);
    expect(new Set(ids).size).toBe(2);
    expect(prompts.map((c) => platformOf(c).surface)).toEqual(["ui", "ui"]);
    expect(prompts.map((c) => platformOf(c).harness)).toEqual([
      "claude-code",
      "claude-code",
    ]);
    const key = draftKey("agent", "s-new");
    expect(readUndelivered(key).map((r) => [r.id, r.reason])).toEqual([
      [ids[0], SENDING_REASON],
      [ids[1], SENDING_REASON],
    ]);

    const socket = h.sockets[0]!;
    socket.emit(accepted("s-new", ids[0]!, false), "s-new");
    socket.emit(turnStarted("s-new", ids[0]), "s-new");
    socket.emit(accepted("s-new", ids[1]!, true), "s-new");
    await expect(first).resolves.toEqual({ promptId: ids[0], queued: false });
    await expect(second).resolves.toEqual({ promptId: ids[1], queued: true });
    expect(
      pageEvents(follower.snapshot()).messages.map((m) => [m.id, m.text]),
    ).toEqual([[ids[0], "one"]]);
    expect(readUndelivered(key)).toEqual([]);
    expect(follower.snapshot().sessionId).toBe("s-new");
    expect(h.sockets).toHaveLength(1);
  });

  // TEST_SCENARIO: the runtime echoes a prompt that starts at once to every socket but the one that sent it, and a Session the follower started was never loaded with its own echoes asked for; the follower keeps the echo itself under the prompt id when the turn starts, at the turn's time, so the page has the owner's message, and both a catch-up from the Address and a whole new replay after a reconnect keep the same messages under the same ids and times: the page is told nothing again.
  it("shows its own prompt without an echo and keeps the reply across a reconnect", async () => {
    let promptId = "";
    const at = "2026-12-17T10:00:00.000Z";
    h.answer = (call) => {
      if (call.method === "session/prompt") {
        promptId = platformOf(call).promptId as string;
        const s = call.socket;
        s.emit(accepted("s-new", promptId, false), "s-new");
        s.emit(turnStarted("s-new", promptId), "s-new", {
          at,
          address: { epoch: "e1", position: 1 },
        });
        s.emit(
          {
            sessionUpdate: "platform_prompt_started",
            sessionId: "s-new",
            promptId,
          },
          "s-new",
        );
        s.emit(chunk("agent_message_chunk", "the reply"), "s-new", {
          turnId: promptId,
        });
        s.emit(
          {
            sessionUpdate: "platform_turn_ended",
            sessionId: "s-new",
            turnId: promptId,
          },
          "s-new",
          { address: { epoch: "e1", position: 3 } },
        );
        return true;
      }
      if (call.method === "session/load") {
        const token = loadTokenOf(call);
        const address = { epoch: "e1", position: 3 };
        if (callsOf("session/load").length === 1) {
          expect(platformOf(call).since).toEqual(address);
          call.resolve({
            _meta: { platform: { turn: { inFlight: false }, address } },
          });
          return true;
        }
        call.socket.emit(
          chunk("user_message_chunk", "my question", promptId),
          "s-new",
          { replayFor: token, at },
        );
        call.socket.emit(chunk("agent_message_chunk", "the reply"), "s-new", {
          replayFor: token,
          turnId: promptId,
        });
        call.resolve({
          _meta: {
            platform: { turn: { inFlight: false }, epochChanged: true },
          },
        });
        return true;
      }
      return false;
    };
    const follower = follow({
      agentId: "agent",
      sessionId: null,
      start: { platform },
    });
    await follower.send("my question");
    await flush();
    expect(callsOf("session/load")).toEqual([]);
    const told = pageEvents(follower.snapshot());
    expect(told.messages.map((m) => [m.role, m.id, m.text])).toEqual([
      ["user", promptId, "my question"],
      ["agent", told.messages[1]!.id, "the reply"],
    ]);

    expect(told.messages[0]!.at).toBe(at);
    for (const socket of [0, 1]) {
      h.sockets[socket]!.drop();
      await flush(1_000);
      const after = pageEvents(follower.snapshot());
      expect(after.messages).toEqual(told.messages);
      expect(diffPageEvents(told, after)).toEqual([]);
    }
    expect(callsOf("session/load")).toHaveLength(2);
  });

  // TEST_SCENARIO: on a socket that a load already asked for its own echoes, the runtime's copy of the echo comes before the turn starts; the follower draws that copy, and the turn's start adds no second one.
  it("draws an echo the runtime still sends once", async () => {
    let promptId = "";
    h.answer = (call) => {
      if (call.method !== "session/prompt") return false;
      promptId = platformOf(call).promptId as string;
      call.socket.emit(accepted("s1", promptId, false), "s1");
      call.socket.emit(chunk("user_message_chunk", "hi", promptId), "s1", {
        ownEcho: true,
        address: { epoch: "e1", position: 7 },
      });
      call.socket.emit(turnStarted("s1", promptId), "s1");
      return true;
    };
    const follower = follow({ agentId: "agent", sessionId: "s1" });
    await follower.ready;
    void follower.send("hi");
    await flush();
    expect(
      pageEvents(follower.snapshot()).messages.map((m) => [m.id, m.text]),
    ).toEqual([[promptId, "hi"]]);
  });

  // TEST_SCENARIO: the runtime accepts a prompt as queued while an idle Session's harness opens; nothing runs ahead of it, so the page is told it is not queued, as the chat shows it.
  it("answers not queued when nothing runs ahead of the prompt", async () => {
    h.answer = (call) => {
      if (call.method !== "session/prompt") return false;
      call.socket.emit(
        accepted("s1", platformOf(call).promptId as string, true),
        "s1",
      );
      return true;
    };
    const follower = follow({ agentId: "agent", sessionId: "s1" });
    await follower.ready;
    await expect(follower.send("hi")).resolves.toMatchObject({ queued: false });
  });

  // TEST_SCENARIO: Stop pressed while the first send is still starting the Session waits until that prompt runs, also through the wait while the new Session's settings apply, because a cancel reaches the harness and not the runtime's queue; it cancels once the turn has started, so the turn the send starts is the one stopped.
  it("stops a first send that is still starting its Session", async () => {
    let releaseNew!: () => void;
    h.answer = (call) => {
      if (call.method !== "session/new") return false;
      releaseNew = () => call.resolve({ sessionId: "s-new" });
      return true;
    };
    const follower = follow({
      agentId: "agent",
      sessionId: null,
      start: { platform },
    });
    void follower.send("go").catch(() => {});
    await flush();
    const stopped = follower.stop();
    await flush();
    expect(h.notified).toEqual([]);
    releaseNew();
    await flush();
    const promptId = platformOf(callsOf("session/prompt")[0]!)
      .promptId as string;
    h.sockets[0]!.emit(accepted("s-new", promptId, true), "s-new");
    await flush();
    expect(h.notified).toEqual([]);
    h.sockets[0]!.emit(turnStarted("s-new", promptId), "s-new");
    h.sockets[0]!.emit(
      {
        sessionUpdate: "platform_prompt_started",
        sessionId: "s-new",
        promptId,
      },
      "s-new",
    );
    await stopped;
    const order = [
      ...h.calls.map((c) => c.method),
      ...h.notified.map((n) => n.method),
    ];
    expect(order).toEqual(["session/new", "session/prompt", "session/cancel"]);
  });

  // TEST_SCENARIO: a message sent while a reply runs waits behind it; Stop does not wait for it to start, cancels the running reply at once, and leaves it in the queue.
  it("stops at once when the send waits behind a running reply", async () => {
    h.answer = (call) => {
      if (call.method !== "session/prompt") return false;
      call.socket.emit(
        accepted("s1", platformOf(call).promptId as string, true),
        "s1",
      );
      return true;
    };
    const follower = follow({ agentId: "agent", sessionId: "s1" });
    await follower.ready;
    h.sockets[0]!.emit(turnStarted("s1", "p0"), "s1");
    await expect(follower.send("next")).resolves.toMatchObject({
      queued: true,
    });
    await follower.stop();
    expect(h.notified.map((n) => n.method)).toEqual(["session/cancel"]);
  });

  // TEST_SCENARIO: another follower of the page closes while this one's first send waits for its Session; the socket is replaced only once the Session's first prompt went out on it, so neither the Session's answer nor its first prompt is lost: the prompt goes again under its id on the new socket, the runtime answers that it holds it, and the new socket does not load the Session before it holds a prompt.
  it("keeps the socket while a Session is being started", async () => {
    let releaseNew!: () => void;
    h.answer = (call) => {
      if (call.method !== "session/new") return false;
      releaseNew = () => call.resolve({ sessionId: "s-new" });
      return true;
    };
    const other = follow({ agentId: "agent", sessionId: "s1" });
    await other.ready;
    const starter = follow({
      agentId: "agent",
      sessionId: null,
      start: { platform },
    });
    const sent = starter.send("first");
    await flush();
    other.close();
    await flush();
    expect(h.sockets).toHaveLength(1);
    h.answer = (call) => {
      if (call.method !== "session/prompt" || call.socket === h.sockets[0])
        return false;
      call.resolve({ _meta: { platform: { duplicate: true } } });
      return true;
    };
    releaseNew();
    await flush();
    expect(h.sockets).toHaveLength(2);
    expect(h.sockets[0]!.ws.readyState).toBe(3);
    const prompts = callsOf("session/prompt");
    expect(prompts.map((c) => [c.socket, c.params.sessionId])).toEqual([
      [h.sockets[0], "s-new"],
      [h.sockets[1], "s-new"],
    ]);
    const id = platformOf(prompts[0]!).promptId;
    expect(platformOf(prompts[1]!).promptId).toBe(id);
    await expect(sent).resolves.toEqual({ promptId: id, queued: false });
    expect(
      callsOf("session/load").filter((c) => c.params.sessionId === "s-new"),
    ).toEqual([]);
  });
});

describe("sending", () => {
  // TEST_SCENARIO: the socket drops after a prompt went out and before the runtime confirmed it; once a new socket is open the follower sends it again under the same prompt id, the runtime answers that it already holds it, and the send ends there: the prompt ran once.
  it("sends an unconfirmed prompt again under its id after a reconnect", async () => {
    h.answer = (call) => {
      if (call.method !== "session/prompt" || call.socket === h.sockets[0])
        return false;
      call.resolve({ _meta: { platform: { duplicate: true } } });
      return true;
    };
    const follower = follow({ agentId: "agent", sessionId: "s1" });
    await follower.ready;
    const sent = follower.send("hi");
    await flush();
    expect(callsOf("session/prompt")).toHaveLength(1);
    h.sockets[0]!.drop();
    await flush(1_000);
    const prompts = callsOf("session/prompt");
    expect(prompts).toHaveLength(2);
    const [id] = prompts.map((c) => platformOf(c).promptId);
    expect(prompts.map((c) => platformOf(c).promptId)).toEqual([id, id]);
    await expect(sent).resolves.toEqual({ promptId: id, queued: false });
    expect(readUndelivered(draftKey("agent", "s1"))).toEqual([]);
  });

  // TEST_SCENARIO: a send the runtime refuses before accepting it fails with the runtime's reason, and its Send Record goes, since the page that sent it was told.
  it("fails a refused send and forgets its record", async () => {
    h.answer = (call) => {
      if (call.method !== "session/prompt") return false;
      call.reject(new Error("The queue is full"));
      return true;
    };
    const follower = follow({ agentId: "agent", sessionId: "s1" });
    await follower.ready;
    await expect(follower.send("hi")).rejects.toThrow("The queue is full");
    expect(readUndelivered(draftKey("agent", "s1"))).toEqual([]);
  });

  // TEST_SCENARIO: only the owner's prompts reach a Page Conversation, so the runtime answers a prompt from anyone else with an error. The follower reports that send as failed, as the chat reports a refused prompt, and drops its Send Record; neither a new socket nor a new follower after a reload sends it again.
  it("never sends again a prompt the runtime refuses for its Sender", async () => {
    h.answer = (call) => {
      if (call.method !== "session/prompt") return false;
      call.reject(
        Object.assign(
          new Error("Only the owner of this page's chat can write in it."),
          { code: -32602 },
        ),
      );
      return true;
    };
    const follower = follow({ agentId: "agent", sessionId: "s1" });
    await follower.ready;
    await expect(follower.send("hi")).rejects.toThrow(
      "Only the owner of this page's chat can write in it.",
    );
    expect(readUndelivered(draftKey("agent", "s1"))).toEqual([]);

    h.sockets[0]!.drop();
    await flush(1_000);
    follower.close();
    const again = follow({ agentId: "agent", sessionId: "s1" });
    await again.ready;
    await flush(1_000);
    expect(callsOf("session/prompt")).toHaveLength(1);
  });

  // TEST_SCENARIO: a Send Record still sending from before a reload was never confirmed; after its load the follower sends it again under its id, as the chat does.
  it("sends a record left from before a reload again after its load", async () => {
    const key = draftKey("agent", "s1");
    localStorage.setItem(
      `platform-undelivered:${key}`,
      JSON.stringify({
        version: 2,
        sends: [
          {
            id: "p-old",
            recordedAt: "2026-12-17T10:00:00.000Z",
            blocks: [{ type: "text", text: "lost?" }],
            droppedAttachments: [],
            reason: SENDING_REASON,
          },
        ],
      }),
    );
    const follower = follow({ agentId: "agent", sessionId: "s1" });
    await follower.ready;
    await flush();
    expect(
      callsOf("session/prompt").map((c) => [
        platformOf(c).promptId,
        c.params.prompt,
      ]),
    ).toEqual([["p-old", [{ type: "text", text: "lost?" }]]]);
  });
});

describe("stopping and paging back", () => {
  // TEST_SCENARIO: Stop cancels the running turn and takes nothing out of the queue, so the waiting messages run next; a reply whose turn never reports an end is closed after the chat's wait.
  it("cancels the turn and leaves the queue", async () => {
    const follower = follow({ agentId: "agent", sessionId: "s1" });
    await follower.ready;
    const socket = h.sockets[0]!;
    socket.emit(chunk("agent_message_chunk", "working"), "s1");
    socket.emit(
      {
        sessionUpdate: "platform_queue_changed",
        sessionId: "s1",
        items: [
          {
            promptId: "p2",
            blocks: [{ type: "text", text: "next" }],
            queuedAt: "2026-12-17T10:00:00.000Z",
            editable: true,
          },
        ],
      },
      "s1",
    );
    await follower.stop();
    expect(h.notified).toEqual([
      { method: "session/cancel", params: { sessionId: "s1" } },
    ]);
    expect(callsOf("platform/removeQueued")).toEqual([]);
    expect(pageEvents(follower.snapshot()).queue).toEqual([
      { promptId: "p2", text: "next" },
    ]);
    expect(lastOf(pageEvents(follower.snapshot()).messages).streaming).toBe(
      true,
    );
    await flush(10_000);
    expect(lastOf(pageEvents(follower.snapshot()).messages).streaming).toBe(
      false,
    );
  });

  // TEST_SCENARIO: the newest tail comes with a cursor to older history; paging back from it returns the page before it, puts it above the conversation, and the start of the conversation has no cursor. A cursor the follower never handed out is refused without a request.
  it("returns the page before the cursor, and none past the start", async () => {
    h.answer = (call) => {
      if (call.method !== "session/load") return false;
      const token = loadTokenOf(call);
      if (platformOf(call).replayBefore === "c1") {
        call.socket.emit(chunk("user_message_chunk", "first", "u0"), "s1", {
          replayFor: token,
        });
        call.socket.emit(chunk("agent_message_chunk", "ok"), "s1", {
          replayFor: token,
        });
        call.resolve({});
        return true;
      }
      call.socket.emit(chunk("user_message_chunk", "latest", "u1"), "s1", {
        replayFor: token,
      });
      call.resolve({ _meta: { platform: { clipped: { older: "c1" } } } });
      return true;
    };
    const follower = follow({ agentId: "agent", sessionId: "s1" });
    await follower.ready;
    expect(pageEvents(follower.snapshot()).older).toBe("c1");
    await expect(follower.loadOlder("made-up")).rejects.toThrow();
    expect(callsOf("session/load")).toHaveLength(1);

    const page = await follower.loadOlder("c1");
    const pageLoad = callsOf("session/load")[1]!;
    expect(platformOf(pageLoad)).toStrictEqual({
      replayBefore: "c1",
      loadToken: loadTokenOf(pageLoad),
    });
    expect(page.map((m) => m.role)).toEqual(["user", "assistant"]);
    const view = pageEvents(follower.snapshot());
    expect(view.messages.map((m) => m.text)).toEqual(["first", "ok", "latest"]);
    expect(view.older).toBeNull();
  });
});

describe("approvals", () => {
  // TEST_SCENARIO: the runtime asks this follower's socket for a permission of the followed Session; the follower reports it as waiting, ignores one of another Session, never answers it, keeps it when the chat empties its own list of requests, as leaving a chat route does, and sees it end when the tool call moves on after an answer given elsewhere.
  it("reports a waiting approval and its end", async () => {
    const follower = follow({ agentId: "agent", sessionId: "s1" });
    await follower.ready;
    const socket = h.sockets[0]!;
    socket.ask("s2", "t0");
    expect(follower.snapshot().waitingApproval).toBe(false);
    socket.ask("s1", "t1");
    expect(follower.snapshot().waitingApproval).toBe(true);
    expect(pageEvents(follower.snapshot()).state).toBe("waiting-approval");
    setPending([]);
    expect(follower.snapshot().waitingApproval).toBe(true);
    socket.emit(
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        status: "in_progress",
      },
      "s1",
    );
    expect(follower.snapshot().waitingApproval).toBe(false);
  });

  // TEST_SCENARIO: a request the runtime still holds is asked again on a new socket; one answered while the socket was down is not, and the turn's end clears what is left.
  it("asks again on a new socket and clears at the turn's end", async () => {
    let held = true;
    h.answer = (call) => {
      if (call.method !== "session/load") return false;
      if (call.socket !== h.sockets[0] && held) call.socket.ask("s1", "t1");
      call.resolve({ _meta: { platform: { turn: { inFlight: true } } } });
      return true;
    };
    const follower = follow({ agentId: "agent", sessionId: "s1" });
    await follower.ready;
    h.sockets[0]!.ask("s1", "t1");
    h.sockets[0]!.drop();
    expect(follower.snapshot().waitingApproval).toBe(true);
    await flush(1_000);
    expect(follower.snapshot().waitingApproval).toBe(true);
    held = false;
    h.sockets[1]!.drop();
    await flush(2_000);
    expect(follower.snapshot().waitingApproval).toBe(false);
    h.sockets[2]!.ask("s1", "t2");
    h.sockets[2]!.emit(
      { sessionUpdate: "platform_turn_ended", sessionId: "s1" },
      "s1",
    );
    expect(follower.snapshot().waitingApproval).toBe(false);
  });
});

describe("the followers of one page", () => {
  // TEST_SCENARIO: a page's followers share one socket and at most eight are open; the ninth is refused with `too-many-open`, a closed one makes room, a follower that leaves while others stay has the socket replaced so its Session is no longer watched, and the last one to close closes the socket.
  it("shares one socket among at most eight followers", async () => {
    const opened = Array.from({ length: 8 }, (_, i) =>
      follow({ agentId: "agent", sessionId: `s${String(i)}` }),
    );
    await Promise.all(opened.map((f) => f.ready));
    expect(h.sockets).toHaveLength(1);
    expect(
      followers.follow({ agentId: "agent", sessionId: "s8" }, () => {}),
    ).toEqual({ ok: false, reason: "too-many-open" });

    opened[0]!.close();
    await flush();
    expect(h.sockets).toHaveLength(2);
    expect(h.sockets[0]!.ws.readyState).toBe(3);
    expect(h.sockets[1]!.ws.readyState).toBe(1);
    expect(
      callsOf("session/load").filter((c) => c.socket === h.sockets[1]),
    ).toHaveLength(7);
    expect(
      followers.follow({ agentId: "agent", sessionId: "s8" }, () => {}).ok,
    ).toBe(true);

    followers.closeAll();
    expect(h.sockets[1]!.ws.readyState).toBe(3);
    await flush(60_000);
    expect(h.sockets).toHaveLength(2);
  });
});
