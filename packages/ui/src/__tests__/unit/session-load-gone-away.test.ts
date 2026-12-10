// TEST_OVERVIEW: Opening a past Session loads it over the chat protocol, and a load whose connection goes away, as when an api-server replica shuts down, is asked again instead of failing.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useAcpSession } from "../../modules/sessions/hooks/use-acp-session.js";
import type { Message } from "../../types.js";

const h = vi.hoisted(() => {
  const deferred = <T>() => {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
  const state = {
    sessionId: null as string | null,
    sessionMode: null,
    messages: [] as Message[],
    queuedPrompts: [] as unknown[],
    setSessionId: (id: string | null) => (state.sessionId = id),
    setMessages: vi.fn((m: Message[]) => (state.messages = m)),
    setBusy: () => {},
    setQueuedPrompts: () => {},
    setRewriting: () => {},
    setHarnessForks: () => {},
    setSessionSteering: () => {},
    setRunStarts: () => {},
    setLastOutputAt: () => {},
    setTurnRunning: () => {},
    setAttribution: () => {},
    setContinuedFrom: () => {},
    setSessionError: vi.fn(),
  };
  return {
    deferred,
    state,
    operable: deferred<void>(),
    load: deferred<Message[]>(),
    fetchSessionHistory: vi.fn(),
    loadSessionHistory: vi.fn(),
    goneAway: new Error("connection went away"),
  };
});

vi.mock("../../store.js", () => ({
  useStore: Object.assign(
    (select: (s: typeof h.state) => unknown) => select(h.state),
    { getState: () => h.state },
  ),
}));
vi.mock("../../query-client.js", () => ({ queryClient: {} }));
vi.mock("../../lib/toast.js", () => ({ emitToast: () => {} }));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useIsAgentOperable: () => false,
  useAgentRunState: () => "hibernated",
  untilAgentOperable: () => h.operable.promise,
}));
vi.mock("../../modules/sessions/api/queries.js", () => ({
  fetchSessionHistory: h.fetchSessionHistory,
  SESSION_HISTORY_TAIL: 200,
  listedSessionRunning: () => false,
  setSessionRunning: () => {},
}));
vi.mock("../../modules/sessions/api/acp-session-ops.js", () => ({
  findAgentSession: async () => null,
}));
vi.mock("../../modules/sessions/hooks/use-acp-connection.js", () => ({
  useAcpConnection: () => ({
    loadSessionHistory: h.loadSessionHistory,
    reset: () => {},
    runtimeIdle: () => false,
    clearRuntimeIdle: () => {},
    connectionRef: { current: null },
  }),
}));
vi.mock("../../modules/acp/close-race.js", () => ({
  connectionWentAway: (e: unknown) => e === h.goneAway,
  isConnectionClosed: (e: unknown) => e === h.goneAway,
}));
vi.mock("../../modules/sessions/hooks/use-acp-prompt.js", () => ({
  useAcpPrompt: () => ({}),
}));
vi.mock("../../modules/sessions/hooks/use-acp-session-engagement.js", () => ({
  useAcpSessionEngagement: () => ({}),
}));
vi.mock("../../modules/sessions/hooks/use-acp-update-handler.js", () => ({
  useAcpUpdateHandler: () => () => {},
}));

const frame = (sessionUpdate: string, text: string) =>
  JSON.stringify({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "s1",
      update: { sessionUpdate, content: { type: "text", text } },
    },
  });

function resumeSession() {
  let resume: ((sid: string) => Promise<void>) | undefined;
  function TestChat() {
    resume = useAcpSession("agent", { current: null }).resumeSession;
    return null;
  }
  renderToStaticMarkup(createElement(TestChat));
  return resume!("s1");
}

const loaded: Message[] = [
  { id: "m1", role: "user", parts: [{ kind: "text", text: "loaded" }] },
] as Message[];

describe("opening a past session whose load loses its connection", () => {
  beforeEach(() => {
    h.state.sessionId = null;
    h.state.messages = [];
    h.state.setMessages.mockClear();
    h.operable = h.deferred();
    h.load = h.deferred();
    h.loadSessionHistory.mockReset().mockImplementation(() => h.load.promise);
    h.state.setSessionError.mockClear();
    h.fetchSessionHistory
      .mockReset()
      .mockResolvedValue([frame("user_message_chunk", "preview")]);
  });

  // TEST_SCENARIO: the api-server replica holding the chat protocol socket shuts down during the load and closes it as going away. The load is asked again on a new socket and the session opens, with no error shown.
  it("asks the load again when its connection goes away", async () => {
    vi.useFakeTimers();
    try {
      h.loadSessionHistory.mockRejectedValueOnce(h.goneAway);
      const resumed = resumeSession();
      await vi.advanceTimersByTimeAsync(500);
      expect(h.loadSessionHistory).toHaveBeenCalledTimes(2);
      h.load.resolve(loaded);
      await resumed;
      expect(h.state.messages).toBe(loaded);
      expect(h.state.setSessionError).not.toHaveBeenCalledWith(
        expect.objectContaining({ kind: expect.anything() }),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
