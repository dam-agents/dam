import {
  createAcpRuntime,
  type AcpRuntime,
  type AcpRuntimeDeps,
} from "../acp-runtime.js";
import { noopAgentRequests } from "../pending-agent-requests.js";
import type { DocumentStoreBackend } from "../../../../../core/document-store.js";
import type { AgentProcess } from "../../../infrastructure/agent-process.js";
import type { ClientChannel } from "../../../infrastructure/client-channel.js";
import {
  createSessionMetadataStore,
  type SessionMetadataStore,
} from "../../../infrastructure/session-metadata-store.js";
import type { UndeliveredPromptStore } from "../../../infrastructure/undelivered-prompt-store.js";
import { createActiveTurnStore } from "../../../infrastructure/active-turn-store.js";
import { createContinuedFromStore } from "../../../infrastructure/continued-from-store.js";
import { createBackgroundWorkRegistry } from "../../background-work-registry.js";
import type { PlatformUndeliveredPrompt } from "api-server-api";

/**
 * TEST_OVERVIEW: Test doubles for the two ports the ACP runtime talks through, plus a world
 * that wires them to a real runtime.
 *
 * These are fakes, not mocks: they implement the port and record what passed
 * through, and the test asserts afterwards. The runtime reads `isOpen()` on
 * every fan-out, so a channel double has to model the open/closed transition
 * rather than stub it.
 *
 * **The rule this file exists to enforce:** never reach a frame by its
 * position. `harness.received("session/prompt")` survives a refactor that
 * reorders or adds frames; `agent.sent[1]` does not. Every accessor here
 * resolves by method, never by index.
 */

export type Frame = Record<string, unknown> & { method?: string; id?: unknown };

export const IDLE_REAP_DELAY_MS = 3_000;

export interface Harness {
  received(method?: string): Frame[];
  receivedMethods(): string[];
  answersTo(id: number): Frame[];
  replyTo(method: string, result?: unknown): void;
  refuseTo(method: string, error: object): void;
  replyToSession(method: string, sessionId: string, result?: unknown): void;
  emit(frame: object): void;
  pushLine(line: string): void;
  exit(): void;
  killed(): boolean;
}

export function createHarness(opts?: { answersLoads?: boolean }): {
  harness: Harness;
  process: AgentProcess;
} {
  const lineHandlers: ((line: string) => void)[] = [];
  const sent: Frame[] = [];
  let killed = false;
  let resolveExit: () => void = () => {};
  const exited = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });

  const process: AgentProcess = {
    pid: undefined,
    send(frame) {
      const sentFrame = frame as Frame;
      sent.push(sentFrame);
      if (opts?.answersLoads && sentFrame.method === "session/load")
        harness.emit({ jsonrpc: "2.0", id: sentFrame.id, result: {} });
    },
    onLine(handler) {
      lineHandlers.push(handler);
    },
    kill() {
      killed = true;
      resolveExit();
    },
    exited,
    exitCause: () => null,
  };

  const received = (method?: string): Frame[] =>
    method === undefined ? [...sent] : sent.filter((f) => f.method === method);

  const harness: Harness = {
    received,
    receivedMethods: () =>
      sent.map((f) => (typeof f.method === "string" ? f.method : "<response>")),
    answersTo: (id) =>
      sent.filter((f) => f.method === undefined && f.id === id),
    replyTo(method, result = {}) {
      const matching = received(method);
      const last = matching[matching.length - 1];
      if (last === undefined) {
        throw new Error(`no ${method} was ever forwarded to the harness`);
      }
      harness.emit({ jsonrpc: "2.0", id: last.id, result });
    },
    refuseTo(method, error) {
      const matching = received(method);
      const last = matching[matching.length - 1];
      if (last === undefined) {
        throw new Error(`no ${method} was ever forwarded to the harness`);
      }
      harness.emit({ jsonrpc: "2.0", id: last.id, error });
    },
    replyToSession(method, sessionId, result = {}) {
      const match = received(method).find(
        (f) =>
          (f.params as { sessionId?: string } | undefined)?.sessionId ===
          sessionId,
      );
      if (match === undefined) {
        throw new Error(
          `no ${method} for ${sessionId} was ever forwarded to the harness`,
        );
      }
      harness.emit({ jsonrpc: "2.0", id: match.id, result });
    },
    emit(frame) {
      harness.pushLine(JSON.stringify(frame));
    },
    pushLine(line) {
      for (const handler of lineHandlers) handler(line);
    },
    exit: () => resolveExit(),
    killed: () => killed,
  };

  return { harness, process };
}

export interface Client {
  send(frame: object): void;
  saw(method: string): Frame[];
  reply(id: number): Frame | undefined;
  closes: { code?: number; reason?: string }[];
  isOpen(): boolean;
  disconnect(): void;
  finishClose(): void;
}

export function createClient(opts?: { deferClose?: boolean }): {
  client: Client;
  channel: ClientChannel;
} {
  const messageHandlers: ((data: string) => void)[] = [];
  const closeHandlers: (() => void)[] = [];
  const sent: string[] = [];
  const closes: { code?: number; reason?: string }[] = [];
  let open = true;
  let closeNotified = false;

  const notifyClose = (): void => {
    if (closeNotified) return;
    closeNotified = true;
    for (const handler of closeHandlers) handler();
  };

  const close = (code?: number, reason?: string): void => {
    if (!open) return;
    open = false;
    closes.push({ code, reason });
    if (!opts?.deferClose) notifyClose();
  };

  const channel: ClientChannel = {
    send(line) {
      if (open) sent.push(line);
    },
    close,
    isOpen: () => open,
    onMessage(handler) {
      messageHandlers.push(handler);
    },
    onClose(handler) {
      closeHandlers.push(handler);
    },
  };

  const client: Client = {
    send(frame) {
      const data = JSON.stringify(frame);
      for (const handler of messageHandlers) handler(data);
    },
    saw(method) {
      return sent
        .map((line) => JSON.parse(line) as Frame)
        .filter((frame) => frame.method === method);
    },
    reply(id) {
      return sent
        .map((line) => JSON.parse(line) as Frame)
        .find((frame) => frame.method === undefined && frame.id === id);
    },
    closes,
    isOpen: () => open,
    disconnect: () => close(1006, "client disconnected"),
    finishClose: () => {
      if (open) return;
      notifyClose();
    },
  };

  return { client, channel };
}

export interface World {
  runtime: AcpRuntime;
  connect(opts?: {
    viewer?: boolean;
    marksSeen?: boolean;
    deferClose?: boolean;
  }): Client;
  harness(): Harness;
  harnessStarted(): boolean;
  harnessCount(): number;
}

export function createInMemoryUndeliveredStore(): UndeliveredPromptStore {
  const sessions = new Map<string, PlatformUndeliveredPrompt[]>();
  return {
    readFor: (sessionId) => sessions.get(sessionId) ?? [],
    remember(sessionId, prompts) {
      const existing = sessions.get(sessionId) ?? [];
      const fresh = prompts.filter((p) => !existing.some((e) => e.id === p.id));
      if (fresh.length > 0) sessions.set(sessionId, [...existing, ...fresh]);
    },
    forget(sessionId, id) {
      const existing = sessions.get(sessionId) ?? [];
      const kept = existing.filter((p) => p.id !== id);
      if (kept.length === 0) sessions.delete(sessionId);
      else sessions.set(sessionId, kept);
      return kept.length !== existing.length;
    },
    forgetSession(sessionId) {
      sessions.delete(sessionId);
    },
  };
}

export const keepsEveryTask = {
  isKeptTask: () => true,
  onChange: () => {},
};

export function createWorld(
  overrides: Partial<Omit<AcpRuntimeDeps, "spawnAgent">> = {},
): World {
  const harnesses: Harness[] = [];

  const runtime = createAcpRuntime({
    workingDir: "/workspace",
    idleReapDelayMs: IDLE_REAP_DELAY_MS,
    agentRequests: noopAgentRequests,
    onArtifactTouch: () => {},
    undeliveredPrompts: createInMemoryUndeliveredStore(),
    continuedFrom: createContinuedFromStore(memoryDocumentBackend(), () =>
      new Date().toISOString(),
    ),
    activeTurns: createActiveTurnStore(memoryDocumentBackend()),
    backgroundWork: createBackgroundWorkRegistry({
      keepPolicy: keepsEveryTask,
    }),
    ...overrides,
    spawnAgent: () => {
      const { harness, process } = createHarness();
      harnesses.push(harness);
      return process;
    },
  });

  return {
    runtime,
    connect(opts) {
      const { client, channel } = createClient({
        deferClose: opts?.deferClose,
      });
      runtime.attach(channel, {
        viewer: opts?.viewer,
        marksSeen: opts?.marksSeen,
      });
      return client;
    },
    harness() {
      const current = harnesses[harnesses.length - 1];
      if (current === undefined) {
        throw new Error("no harness has been started yet");
      }
      return current;
    },
    harnessStarted: () => harnesses.length > 0,
    harnessCount: () => harnesses.length,
  };
}

export const frames = {
  initialize: (id: number) => ({
    jsonrpc: "2.0",
    id,
    method: "initialize",
    params: { protocolVersion: 1 },
  }),
  newSession: (id: number) => ({
    jsonrpc: "2.0",
    id,
    method: "session/new",
    params: { cwd: "." },
  }),
  listSessions: (id: number) => ({
    jsonrpc: "2.0",
    id,
    method: "session/list",
    params: {},
  }),
  loadSession: (id: number, sessionId: string) => ({
    jsonrpc: "2.0",
    id,
    method: "session/load",
    params: { sessionId, cwd: "." },
  }),
  prompt: (id: number, sessionId: string, text: string) => ({
    jsonrpc: "2.0",
    id,
    method: "session/prompt",
    params: { sessionId, prompt: [{ type: "text", text }] },
  }),
  requestPermission: (id: number, sessionId: string, tool = "bash") => ({
    jsonrpc: "2.0",
    id,
    method: "session/request_permission",
    params: {
      sessionId,
      toolCall: { toolCallId: `tc-${id}`, title: tool },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ],
    },
  }),
  permissionAnswer: (id: number, optionId = "allow") => ({
    jsonrpc: "2.0",
    id,
    result: { outcome: { outcome: "selected", optionId } },
  }),
  agentMessage: (sessionId: string, text: string, messageId?: string) => ({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
        ...(messageId !== undefined && { messageId }),
      },
    },
  }),
};

export const PROCESS_DIED = {
  code: -32603,
  message:
    "Internal error: The Claude Agent process exited unexpectedly. Please start a new session.",
};

export function promptTextsOf(harness: Harness): string[] {
  return harness.received("session/prompt").map((frame) => {
    const params = frame.params as { prompt?: { text?: string }[] };
    return (params.prompt ?? []).map((block) => block.text ?? "").join("");
  });
}

export interface SessionMetadata {
  store: SessionMetadataStore;
  unread(sessionId: string): boolean;
}

export function memoryDocumentBackend(): DocumentStoreBackend {
  return {
    open(_name, opts) {
      let state = opts.initial();
      return {
        read: () => state,
        write(next) {
          state = next;
        },
      };
    },
  };
}

export function sharedDocumentBackend(): DocumentStoreBackend {
  const documents = new Map<string, unknown>();
  return {
    open(name, opts) {
      if (!documents.has(name)) documents.set(name, opts.initial());
      return {
        read: () => documents.get(name) as ReturnType<typeof opts.initial>,
        write(next) {
          documents.set(name, next);
        },
      };
    },
  };
}

export function createSessionMetadata(): SessionMetadata {
  let tick = 0;
  const store = createSessionMetadataStore(memoryDocumentBackend(), () =>
    new Date(Date.UTC(2026, 0, 1) + ++tick * 1000).toISOString(),
  );
  return {
    store,
    unread(sessionId) {
      const entry = store.get(sessionId);
      if (entry?.lastActivityAt === undefined || entry.seenAt === undefined) {
        return false;
      }
      return entry.lastActivityAt > entry.seenAt;
    },
  };
}

export function transcriptOf(client: Client): string[] {
  return client.saw("session/update").map((frame) => {
    const params = frame.params as {
      sessionId?: string;
      update?: { content?: { text?: string } };
    };
    return `${params.sessionId}: ${params.update?.content?.text}`;
  });
}
