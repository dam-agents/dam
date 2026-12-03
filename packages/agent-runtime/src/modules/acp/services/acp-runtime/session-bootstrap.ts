import type { PlatformReplayTurnMeta } from "api-server-api";
import { match } from "ts-pattern";

import type { JsonRpcId } from "api-server-api";
import { rewriteAuthError, rewriteCwd } from "../../domain/mappers.js";
import type { ClientChannel } from "../../infrastructure/client-channel.js";
import type { HistoryProvider } from "../../infrastructure/history-provider.js";
import type { Sender } from "agent-runtime-api";
import type {
  PlatformContinuedFrom,
  PlatformSenderEntry,
  PlatformUndeliveredPrompt,
  PlatformVerdict,
  QueuedPrompt,
  SessionSteering,
} from "api-server-api";
import type { ReplayClip, SessionTranscript } from "./session-transcript.js";

type WaiterKind = "load" | "resume";

interface Attribution {
  senders: PlatformSenderEntry[];
  verdicts: PlatformVerdict[];
}

const NO_ATTRIBUTION: Attribution = { senders: [], verdicts: [] };

interface Waiter {
  kind: WaiterKind;
  channel: ClientChannel;
  originalId: JsonRpcId;
  tail: boolean;
  loadToken?: string;
}

type HistorySource = "memory" | "file" | "provider" | "harness";

interface ServedHistory {
  source: HistorySource;
  readMs: number;
}

interface BootstrapState {
  startedAt: number;
  waiters: Waiter[];
  fills: ((loaded: boolean) => void)[];
  adjustLines?: (lines: string[]) => string[];
  deadline: ReturnType<typeof setTimeout>;
  harnessLoadId: number | null;
  harnessLoadDeferred: boolean;
}

export interface SessionBootstrap {
  requestResume(
    channel: ClientChannel,
    originalId: JsonRpcId,
    sessionId: string,
  ): void;
  requestLoad(
    channel: ClientChannel,
    originalId: JsonRpcId,
    sessionId: string,
    opts?: { tail?: boolean; loadToken?: string },
  ): void;
  requestPage(
    channel: ClientChannel,
    originalId: JsonRpcId,
    sessionId: string,
    cursor: string,
    opts?: { loadToken?: string },
  ): void;
  fill(
    sessionId: string,
    done: (loaded: boolean) => void,
    adjustLines?: (lines: string[]) => string[],
  ): void;
  onLoadResponse(sessionId: string, frame: unknown): void;
  harnessLoadFreed(sessionId: string): void;
  has(sessionId: string): boolean;
  dropChannel(channel: ClientChannel): void;
  clear(): void;
}

export interface SessionCapabilities {
  forks?: boolean;
  steering?: SessionSteering;
}

export interface SessionBootstrapDeps {
  transcript: SessionTranscript;
  capabilities(): SessionCapabilities;
  engage(channel: ClientChannel, sessionId: string): void;
  openLoadRoute(sessionId: string): number;
  sendToAgent(frame: unknown): void;
  workingDir: string;
  loadTimeoutMs: number;
  log(msg: string): void;
  historyProvider?: HistoryProvider;
  mediaHistory?: (sessionId: string) => Promise<string[] | null>;
  historyPageFrames: number;
  onProviderServed(sessionId: string): void;
  harnessLoadOrphaned(sessionId: string): boolean;
  turnInFlight(sessionId: string): boolean;
  turnStartedAt(sessionId: string): string | undefined;
  interruption(
    sessionId: string,
  ): { startedAt: string; stopped?: true } | undefined;
  undeliveredFor(sessionId: string): PlatformUndeliveredPrompt[];
  settleUnstored(sessionId: string): PlatformUndeliveredPrompt[] | null;
  queueOf(sessionId: string): QueuedPrompt[];
  supersededFor(sessionId: string): string[];
  runStartsOf(sessionId: string): string[];
  attributionOf(sessionId: string): Attribution;
  turnSenderOf(sessionId: string): Sender | undefined;
  continuedFromOf(sessionId: string): PlatformContinuedFrom | null;
  onLoadOrphaned(sessionId: string, outboundId: number): void;
  mcpServersFor(sessionId: string): unknown[];
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Answers session/load and session/resume from the
 * Session Transcript when it already holds the session, so the harness is not
 * asked twice for the same history. When the transcript is cold (first attach
 * after a machine restart), at most one session/load per session goes to the
 * harness; every load or resume for that session parks as a waiter, and the
 * replayed lines fill the transcript without reaching any channel. When the
 * response lands, every parked waiter is served from the transcript — a load
 * gets the transcript's newest tail, a resume gets no replay — or receives the
 * harness's error if the load failed. A cold fill has one deadline
 * (loadTimeoutMs) spanning the provider attempt and any harness fallback:
 * when it fires, every waiter receives a timeout error and the state is
 * cleared. A fill whose harness load was already sent leaves that load
 * orphaned — the harness still owes a response, and its replay carries no
 * request correlation — so the orphan is reported to the runtime, which
 * suppresses the session's frames until it settles. A later request may
 * refill from the provider, which needs no harness, but never sends a second
 * harness load for the same session: two overlapping loads produce frames
 * nothing can attribute. A fill parked behind such an orphan sends its own
 * harness load once the orphan answers, since the harness is then free to
 * load the session again. A client's session/resume never reaches the harness
 * at all: the runtime answers it here, which hides harnesses that cannot
 * resume. requestPage serves older transcript ranges for a load that carries a
 * replayBefore cursor; the cursor names one transcript generation, or a
 * position in the Session's Replay Log, so a cursor minted before a rebuild is
 * refused rather than bootstrapped or served from a renumbered log. The
 * waiters of a fill are answered once its lines reached the Replay Log, or
 * after a second at most, so the cursor they get names a position in the file
 * and still pages after the runtime forgets the idle Session.
 * A failed load of a Session the harness never stored settles it: the prompt
 * its cut first turn kept becomes undelivered, a Session that holds no prompt
 * is retired, and the error carries `data.platform.unstored` with the
 * undelivered prompts, so a client can offer them again in a new Session.
 * When the harness image declares a session-history provider, a cold fill
 * prefers it: the provider's replay lines fill the transcript with no harness
 * process at all, the response is synthesized with placeholder metadata, and
 * the session is reported provider-served so the runtime knows the harness
 * itself has not loaded it yet. Any provider failure falls back to the
 * harness load. A fill that starts for a tail load asks a provider that reads
 * windows, the Session's Replay Log, for the newest part of the history alone,
 * so a cold open does not read what it does not show; its log then continues
 * before its first entry in that log, and a page past the log's start is read
 * from it. A Session with no Replay Log answers no window, and is read whole.
 * A fill for anything else — a whole load, the runtime's own fill — reads the
 * whole history, as one that keeps the conversation must, and a whole load
 * of a log filled that way first replays the history before it.
 * fill runs the same cold fill for the runtime itself, with no client
 * waiting: it reports whether the transcript now holds the session.
 * A load or a page whose replay reaches an image the transcript dropped
 * over its cap first reads the harness's own history through mediaHistory,
 * the image's session-history provider, and hands it over, so the image
 * keeps its bytes; a load just filled hands over the lines it was filled
 * from. With no provider, or one that fails, the replay goes on from the
 * transcript alone.
 */
const WRITTEN_WAIT_MS = 1_000;

function onceWritten(written: Promise<void> | null, then: () => void): void {
  if (written === null) {
    then();
    return;
  }
  let answered = false;
  const answer = () => {
    if (answered) return;
    answered = true;
    clearTimeout(timer);
    then();
  };
  const timer = setTimeout(answer, WRITTEN_WAIT_MS);
  written.then(answer, answer);
}

export function createSessionBootstrap(
  deps: SessionBootstrapDeps,
): SessionBootstrap {
  const bootstrapBySession = new Map<string, BootstrapState>();

  function withReplayMeta(
    value: unknown,
    clip: ReplayClip,
    turn: PlatformReplayTurnMeta | null,
    undelivered: PlatformUndeliveredPrompt[],
    superseded: string[],
    runStarts: string[],
    queue: QueuedPrompt[],
    continuedFrom: PlatformContinuedFrom | null,
    attribution: Attribution,
    capabilities: SessionCapabilities,
    history: ServedHistory | null = null,
  ): unknown {
    const extras: Record<string, unknown> = { ...capabilities };
    if (history !== null) extras.history = history;
    if (clip.clipped)
      extras.clipped = clip.older !== undefined ? { older: clip.older } : {};
    if (turn !== null) extras.turn = turn;
    if (undelivered.length > 0) extras.undelivered = undelivered;
    if (superseded.length > 0) extras.superseded = superseded;
    if (runStarts.length > 0) extras.runStarts = runStarts;
    if (queue.length > 0) extras.queue = queue;
    if (continuedFrom !== null) extras.continuedFrom = continuedFrom;
    if (attribution.senders.length > 0) extras.senders = attribution.senders;
    if (attribution.verdicts.length > 0) extras.verdicts = attribution.verdicts;
    if (Object.keys(extras).length === 0) return value;
    const base =
      typeof value === "object" && value !== null
        ? (value as Record<string, unknown>)
        : {};
    const meta =
      typeof base._meta === "object" && base._meta !== null
        ? (base._meta as Record<string, unknown>)
        : {};
    const platform =
      typeof meta.platform === "object" && meta.platform !== null
        ? (meta.platform as Record<string, unknown>)
        : {};
    return {
      ...base,
      _meta: {
        ...meta,
        platform: { ...platform, ...extras },
      },
    };
  }

  function turnMetaOf(sessionId: string): PlatformReplayTurnMeta {
    const interruption = deps.interruption(sessionId);
    const sender = deps.turnSenderOf(sessionId);
    const startedAt = deps.turnStartedAt(sessionId);
    return {
      inFlight: deps.turnInFlight(sessionId),
      ...(startedAt !== undefined && { startedAt }),
      ...(sender !== undefined && { sender }),
      ...(interruption && { interruptedAt: interruption.startedAt }),
      ...(interruption?.stopped && { interruptedByStop: true }),
    };
  }
  function respondFromLog(
    kind: WaiterKind,
    channel: ClientChannel,
    originalId: JsonRpcId,
    sessionId: string,
    tail: boolean,
    loadToken?: string,
    olderSent = false,
    served: ServedHistory = { source: "memory", readMs: 0 },
    history?: readonly string[],
  ): void {
    const metadata = deps.transcript.metadataOf(sessionId);
    if (!metadata.cached) {
      throw new Error(
        `bootstrap serve for ${sessionId} without cached metadata`,
      );
    }
    let clip: ReplayClip = { clipped: false };
    match(kind)
      .with("load", () => {
        clip = deps.transcript.catchUp(channel, sessionId, {
          tail,
          replayFor: loadToken,
          ...(history && { history }),
        });
        if (olderSent) clip = { clipped: false };
        deps.engage(channel, sessionId);
      })
      .with("resume", () => {
        deps.engage(channel, sessionId);
        deps.transcript.advanceToTail(channel, sessionId);
      })
      .exhaustive((unexpected) => {
        deps.log(`unexpected waiter kind: ${String(unexpected)}`);
      });
    const response = JSON.stringify({
      jsonrpc: "2.0",
      id: originalId,
      result: withReplayMeta(
        metadata.value,
        clip,
        kind === "load" ? turnMetaOf(sessionId) : null,
        kind === "load" ? deps.undeliveredFor(sessionId) : [],
        kind === "load" ? deps.supersededFor(sessionId) : [],
        kind === "load" ? deps.runStartsOf(sessionId) : [],
        kind === "load" ? deps.queueOf(sessionId) : [],
        kind === "load" ? deps.continuedFromOf(sessionId) : null,
        kind === "load" ? deps.attributionOf(sessionId) : NO_ATTRIBUTION,
        deps.capabilities(),
        kind === "load" ? served : null,
      ),
    });
    if (channel.isOpen()) channel.send(rewriteAuthError(response));
  }

  function withMediaHistory(
    sessionId: string,
    needed: boolean,
    then: (history: readonly string[] | undefined) => void,
  ): void {
    if (!needed || !deps.mediaHistory) {
      then(undefined);
      return;
    }
    void deps
      .mediaHistory(sessionId)
      .catch(() => null)
      .then((history) => then(history ?? undefined));
  }

  function loadFromLog(
    channel: ClientChannel,
    originalId: JsonRpcId,
    sessionId: string,
    tail: boolean,
    loadToken: string | undefined,
    olderSent = false,
  ): void {
    withMediaHistory(
      sessionId,
      deps.transcript.catchUpNeedsHistory(channel, sessionId, { tail }),
      (history) => {
        if (!channel.isOpen()) return;
        if (!deps.transcript.metadataOf(sessionId).cached) {
          park(sessionId, {
            kind: "load",
            channel,
            originalId,
            tail,
            loadToken,
          });
          return;
        }
        respondFromLog(
          "load",
          channel,
          originalId,
          sessionId,
          tail,
          loadToken,
          olderSent,
          undefined,
          history,
        );
      },
    );
  }

  function withUnstoredData(sessionId: string, frame: unknown): unknown {
    const error = (frame as { error?: unknown } | null)?.error;
    if (typeof error !== "object" || error === null) return frame;
    const undelivered = deps.settleUnstored(sessionId);
    if (undelivered === null) return frame;
    const data = (error as { data?: unknown }).data;
    return {
      ...(frame as object),
      error: {
        ...error,
        data: {
          ...(typeof data === "object" && data !== null ? data : {}),
          platform: { unstored: true, undelivered },
        },
      },
    };
  }

  function startHarnessLoad(sessionId: string, state: BootstrapState): void {
    deps.transcript.fillSource(sessionId, "whole");
    if (deps.harnessLoadOrphaned(sessionId)) {
      deps.log(
        `not loading ${sessionId} from the harness yet: an earlier load is still unanswered`,
      );
      state.harnessLoadDeferred = true;
      return;
    }
    state.harnessLoadDeferred = false;
    const outboundId = deps.openLoadRoute(sessionId);
    state.harnessLoadId = outboundId;
    const loadFrame = {
      jsonrpc: "2.0",
      id: outboundId,
      method: "session/load",
      params: {
        sessionId,
        cwd: ".",
        mcpServers: deps.mcpServersFor(sessionId),
      },
    };
    deps.sendToAgent(rewriteCwd(loadFrame, deps.workingDir));
  }

  function serveFromProvider(
    sessionId: string,
    lines: string[],
    older: string | null = null,
  ): void {
    const boot = bootstrapBySession.get(sessionId);
    if (!boot) return;
    const served = boot.adjustLines ? boot.adjustLines(lines) : lines;
    for (const line of served) deps.transcript.appendReplay(sessionId, line);
    if (older !== null) deps.transcript.continuesBefore(sessionId, older);
    deps.transcript.cacheMetadata(
      sessionId,
      { sessionId, modes: null, configOptions: null },
      { synthetic: true },
    );
    deps.onProviderServed(sessionId);
    const written = deps.transcript.settle(sessionId);
    clearTimeout(boot.deadline);
    bootstrapBySession.delete(sessionId);
    const history: ServedHistory = {
      source: deps.transcript.servedFromFile(sessionId) ? "file" : "provider",
      readMs: Date.now() - boot.startedAt,
    };
    for (const done of boot.fills) done(true);
    onceWritten(written, () => {
      for (const waiter of boot.waiters) {
        if (!waiter.channel.isOpen()) continue;
        respondFromLog(
          waiter.kind,
          waiter.channel,
          waiter.originalId,
          sessionId,
          waiter.tail,
          waiter.loadToken,
          false,
          history,
          served,
        );
      }
    });
  }

  function expireFill(sessionId: string, state: BootstrapState): void {
    if (bootstrapBySession.get(sessionId) !== state) return;
    bootstrapBySession.delete(sessionId);
    deps.log(`cold fill of ${sessionId} timed out`);
    for (const done of state.fills) done(false);
    for (const waiter of state.waiters) {
      if (!waiter.channel.isOpen()) continue;
      waiter.channel.send(
        rewriteAuthError(
          JSON.stringify({
            jsonrpc: "2.0",
            id: waiter.originalId,
            error: {
              code: -32000,
              message: "the harness did not answer the session load in time",
            },
          }),
        ),
      );
    }
    if (state.harnessLoadId !== null) {
      deps.onLoadOrphaned(sessionId, state.harnessLoadId);
    }
  }

  function park(
    sessionId: string,
    waiter: Waiter | null,
    fill?: (loaded: boolean) => void,
    adjustLines?: (lines: string[]) => string[],
  ): void {
    const boot = bootstrapBySession.get(sessionId);
    if (boot) {
      if (waiter !== null) boot.waiters.push(waiter);
      if (fill !== undefined) boot.fills.push(fill);
      boot.adjustLines ??= adjustLines;
      return;
    }
    const state: BootstrapState = {
      startedAt: Date.now(),
      waiters: waiter === null ? [] : [waiter],
      fills: fill === undefined ? [] : [fill],
      adjustLines,
      harnessLoadId: null,
      harnessLoadDeferred: false,
      deadline: setTimeout(
        () => expireFill(sessionId, state),
        deps.loadTimeoutMs,
      ),
    };
    bootstrapBySession.set(sessionId, state);
    const provider = deps.historyProvider;
    if (!provider) {
      startHarnessLoad(sessionId, state);
      return;
    }
    const whole = () =>
      provider.fetch(sessionId).then((lines) => {
        if (bootstrapBySession.get(sessionId) !== state) return;
        if (lines === null) {
          startHarnessLoad(sessionId, state);
          return;
        }
        serveFromProvider(sessionId, lines);
      });
    const window = provider.window?.bind(provider);
    if (
      !window ||
      waiter?.kind !== "load" ||
      !waiter.tail ||
      fill !== undefined ||
      adjustLines !== undefined
    ) {
      void whole();
      return;
    }
    void window(sessionId, { frames: deps.historyPageFrames }).then(
      (newest) => {
        if (bootstrapBySession.get(sessionId) !== state) return;
        if (newest === null || !tailAlone(state)) {
          void whole();
          return;
        }
        serveFromProvider(sessionId, newest.lines, newest.older);
      },
    );
  }

  function tailAlone(state: BootstrapState): boolean {
    return (
      state.fills.length === 0 &&
      state.adjustLines === undefined &&
      state.waiters.every((w) => w.kind === "resume" || w.tail)
    );
  }

  function loadWithOlder(
    channel: ClientChannel,
    originalId: JsonRpcId,
    sessionId: string,
    before: string,
    loadToken: string | undefined,
  ): void {
    void deps.historyProvider!.window!(sessionId, {
      frames: Number.MAX_SAFE_INTEGER,
      before,
    }).then((older) => {
      if (!channel.isOpen()) return;
      if (older !== null)
        deps.transcript.replayLines(channel, older.lines, {
          replayFor: loadToken,
        });
      loadFromLog(
        channel,
        originalId,
        sessionId,
        false,
        loadToken,
        older !== null,
      );
    });
  }

  function pageFromHistory(
    channel: ClientChannel,
    originalId: JsonRpcId,
    sessionId: string,
    metadata: unknown,
    before: string,
    loadToken: string | undefined,
  ): void {
    void deps.historyProvider!.window!(sessionId, {
      frames: deps.historyPageFrames,
      before,
    }).then((page) => {
      if (!channel.isOpen()) return;
      if (page === null) {
        channel.send(expiredPage(originalId));
        return;
      }
      deps.transcript.replayLines(channel, page.lines, {
        replayFor: loadToken,
      });
      const older =
        page.older === null
          ? null
          : deps.transcript.historyCursor(sessionId, page.older);
      channel.send(
        rewriteAuthError(
          JSON.stringify({
            jsonrpc: "2.0",
            id: originalId,
            result: withReplayMeta(
              metadata,
              older === null ? { clipped: false } : { clipped: true, older },
              null,
              [],
              [],
              [],
              [],
              null,
              NO_ATTRIBUTION,
              deps.capabilities(),
            ),
          }),
        ),
      );
    });
  }

  function expiredPage(originalId: JsonRpcId): string {
    return JSON.stringify({
      jsonrpc: "2.0",
      id: originalId,
      error: {
        code: -32602,
        message: "replay window expired; load the session again",
      },
    });
  }

  return {
    requestResume(channel, originalId, sessionId) {
      deps.engage(channel, sessionId);
      if (deps.transcript.metadataOf(sessionId).cached) {
        respondFromLog("resume", channel, originalId, sessionId, false);
        return;
      }
      park(sessionId, { kind: "resume", channel, originalId, tail: false });
    },

    requestLoad(channel, originalId, sessionId, opts) {
      const tail = opts?.tail ?? false;
      const before = tail ? null : deps.transcript.historyStart(sessionId);
      if (
        before !== null &&
        deps.historyProvider?.window &&
        deps.transcript.metadataOf(sessionId).cached
      ) {
        loadWithOlder(channel, originalId, sessionId, before, opts?.loadToken);
        return;
      }
      if (deps.transcript.metadataOf(sessionId).cached) {
        loadFromLog(channel, originalId, sessionId, tail, opts?.loadToken);
        return;
      }
      park(sessionId, {
        kind: "load",
        channel,
        originalId,
        tail,
        loadToken: opts?.loadToken,
      });
    },

    requestPage(channel, originalId, sessionId, cursor, opts) {
      const metadata = deps.transcript.metadataOf(sessionId);
      const before = metadata.cached
        ? deps.transcript.historyBefore(sessionId, cursor)
        : null;
      if (metadata.cached && before !== null && deps.historyProvider?.window) {
        pageFromHistory(
          channel,
          originalId,
          sessionId,
          metadata.value,
          before,
          opts?.loadToken,
        );
        return;
      }
      withMediaHistory(
        sessionId,
        metadata.cached && deps.transcript.pageNeedsHistory(sessionId, cursor),
        (history) => {
          if (!channel.isOpen()) return;
          const current = deps.transcript.metadataOf(sessionId);
          const page = current.cached
            ? deps.transcript.replayPage(channel, sessionId, cursor, {
                replayFor: opts?.loadToken,
                ...(history && { history }),
              })
            : ({ ok: false } as const);
          if (!current.cached || !page.ok) {
            channel.send(expiredPage(originalId));
            return;
          }
          const response = JSON.stringify({
            jsonrpc: "2.0",
            id: originalId,
            result: withReplayMeta(
              current.value,
              page.clip,
              null,
              [],
              [],
              [],
              [],
              null,
              NO_ATTRIBUTION,
              deps.capabilities(),
            ),
          });
          channel.send(rewriteAuthError(response));
        },
      );
    },

    fill(sessionId, done, adjustLines) {
      if (deps.transcript.metadataOf(sessionId).cached) {
        done(true);
        return;
      }
      park(sessionId, null, done, adjustLines);
    },

    onLoadResponse(sessionId, frame) {
      const boot = bootstrapBySession.get(sessionId);
      if (!boot) return;
      clearTimeout(boot.deadline);
      bootstrapBySession.delete(sessionId);
      const loadFailed = !deps.transcript.metadataOf(sessionId).cached;
      const failure = loadFailed ? withUnstoredData(sessionId, frame) : frame;
      for (const done of boot.fills) done(!loadFailed);
      if (loadFailed) {
        for (const waiter of boot.waiters) {
          if (!waiter.channel.isOpen()) continue;
          const out = JSON.stringify({
            ...(failure as object),
            id: waiter.originalId,
          });
          waiter.channel.send(rewriteAuthError(out));
        }
        return;
      }
      const history: ServedHistory = {
        source: "harness",
        readMs: Date.now() - boot.startedAt,
      };
      const written = deps.transcript.settle(sessionId);
      onceWritten(written, () => {
        for (const waiter of boot.waiters) {
          if (!waiter.channel.isOpen()) continue;
          respondFromLog(
            waiter.kind,
            waiter.channel,
            waiter.originalId,
            sessionId,
            waiter.tail,
            waiter.loadToken,
            false,
            history,
          );
        }
      });
    },

    harnessLoadFreed(sessionId) {
      const state = bootstrapBySession.get(sessionId);
      if (state?.harnessLoadDeferred) startHarnessLoad(sessionId, state);
    },

    has(sessionId) {
      return bootstrapBySession.has(sessionId);
    },

    dropChannel(channel) {
      for (const state of bootstrapBySession.values()) {
        state.waiters = state.waiters.filter((w) => w.channel !== channel);
      }
    },

    clear() {
      for (const state of bootstrapBySession.values()) {
        clearTimeout(state.deadline);
        for (const done of state.fills) done(false);
      }
      bootstrapBySession.clear();
    },
  };
}
