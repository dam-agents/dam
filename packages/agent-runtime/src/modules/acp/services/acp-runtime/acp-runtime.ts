import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { match } from "ts-pattern";
import { z } from "zod";
import {
  MODEL_REFUSED_BY_HARNESS_REASON,
  type OnceOriginSession,
  type PendingRestart,
  type Sender,
  type Session,
} from "agent-runtime-api";
import {
  buildPlatformSenderRecordedNotification,
  buildPlatformTurnStartedNotification,
  buildPlatformQueueRecordNotification,
  platformLineAddressSchema,
  platformPromptAgeSchema,
  buildPlatformVerdictRecordedNotification,
  stampedSenderOf,
  buildPlatformQueueChangedNotification,
  buildPlatformSessionResetNotification,
  buildPlatformRunEndedNotification,
  buildPlatformRunStartedNotification,
  capInlineImages,
  buildPlatformTurnEndedNotification,
  jsonRpcErrorDetails,
  platformRemoveQueuedParamsSchema,
  platformSteerQueuedParamsSchema,
  platformRewriteFromParamsSchema,
  platformUndeliveredPromptSchema,
  platformUpdateQueuedParamsSchema,
  PROMPT_NOT_QUEUED_CODE,
  PROMPT_NOT_QUEUED_MESSAGE,
  promptBlockSchema,
  REWRITE_BUSY_CODE,
  REWRITE_REFUSED_CODE,
  separateRendererBlocks,
  SessionType,
  STEER_METHOD,
  steerRequestParamsSchema,
  steerResponseSchema,
  steeringSupported,
  type PromptBlock,
  type SessionSteering,
  type PlatformTurnEndedParams,
  type JsonRpcFrame,
  type JsonRpcResponse,
  type PlatformRewriteFromParams,
  type PlatformUpdateQueuedParams,
  type PlatformUndeliveredPrompt,
} from "api-server-api";

import {
  createToolActivityReader,
  type ToolActivity,
} from "../../../changes/index.js";
import {
  frameDirectPrompt,
  isDirectSurface,
} from "../../domain/direct-turn.js";
import {
  PAGE_CONVERSATION_WRITE_REFUSED,
  takesSender,
} from "../../domain/page-conversation-writer.js";
import {
  withChannelRules,
  withLeadingText,
} from "../../domain/channel-rules.js";
import {
  isNonNullObject,
  isRequest,
  isResponse,
  paramsOf,
  parseFrame,
  resultOf,
  sessionUpdateOf,
  stringAt,
  type JsonRpcId,
} from "api-server-api";
import {
  harnessLostSession,
  rewriteAuthError,
  rewriteCwd,
  undeliveredOf,
} from "../../domain/mappers.js";
import {
  rewriteCutOf,
  takeBackCutOf,
  withOriginalTimes,
  type RewriteCut,
} from "../../domain/rewrite-cut.js";
import {
  composeSessionList,
  type ListedHarnessSession,
} from "../../domain/session-list.js";
import type { AgentProcess } from "../../infrastructure/agent-process.js";
import type { ClientChannel } from "../../infrastructure/client-channel.js";
import type { HistoryProvider } from "../../infrastructure/history-provider.js";
import type { SessionCutProvider } from "../../infrastructure/session-cut-provider.js";
import type { PlatformSessionOf } from "../../infrastructure/terminal-session-pins.js";
import {
  platformSessionMetaSchema,
  type PlatformSessionMeta,
  type SessionMetadataStore,
} from "../../infrastructure/session-metadata-store.js";
import type { RunResultStore } from "../../infrastructure/run-result-store.js";
import type { UndeliveredPromptStore } from "../../infrastructure/undelivered-prompt-store.js";
import type { ReplayLogs } from "../../infrastructure/replay-log-store.js";
import { withReplayLog } from "./replay-history.js";
import { redactClientFrame } from "./client-frame-redaction.js";
import type { ActiveTurnStore } from "../../infrastructure/active-turn-store.js";
import type {
  BackgroundWorkRegistry,
  HeldSession,
} from "../background-work-registry.js";
import {
  createHarnessLease,
  type HarnessTeardownReason,
} from "./harness-lease.js";
import {
  createPendingAgentRequests,
  type AgentRequestObserver,
} from "./pending-agent-requests.js";
import { createAutonomousTurns } from "./autonomous-turns.js";
import { createChatFormChecks } from "./chat-form-checks.js";
import { createHarnessActivity } from "./harness-activity.js";
import { createLocalCommandEchoes } from "./local-command-echoes.js";
import type { HarnessStatePort } from "../../domain/harness-state.js";
import {
  createPromptScheduler,
  type ModeRole,
  type PromptFate,
  type PromptSubmission,
  type SteerOnlyAnswer,
  type SteerOutcome,
} from "./prompt-scheduler.js";
import { createInterruptSteers } from "./interrupt-steers.js";
import { createServedSteers, type ServedSteers } from "./served-steers.js";
import {
  createSessionBootstrap,
  type SessionCapabilities,
} from "./session-bootstrap.js";
import {
  createSessionTranscript,
  type SessionTranscript,
} from "./session-transcript.js";
import {
  createSessionController,
  type SessionController,
} from "../session-controller.js";
import {
  createPromptQueueStore,
  type PromptQueueStore,
} from "../prompt-queue-store.js";
import {
  promptStateIn,
  waitingFromLog,
  type WaitingPrompt,
} from "../../domain/queue-records.js";
import { MAX_RESUME_ATTEMPTS } from "../interrupted-turn-recovery.js";
import { platformOf, withPlatform } from "../../domain/platform-meta.js";
import { verdictOf, withoutAnsweredBy } from "../../domain/attribution.js";
import { cutToolCallFrame, withCutMark } from "../../domain/cut-tool-calls.js";

const DEFAULT_ORPHAN_TTL_MS = 10 * 60 * 1000;

const DEFAULT_ENV_FORCE_RECYCLE_MS = 60 * 1000;
const CALL_DRAIN_MS = 10 * 1000;

const DEFAULT_WARM_START_TIMEOUT_MS = 15 * 1000;
const DEFAULT_SPAWN_WORK_TIMEOUT_MS = 5 * 1000;

export const DEFAULT_LOG_BYTES_CAP = 10 * 1024 * 1024;

export const DEFAULT_REPLAY_TAIL_EVENTS = 200;

const DEFAULT_HARNESS_LOAD_TIMEOUT_MS = 30 * 1000;

const SENDER_WRITES = new Set([
  "session/prompt",
  STEER_METHOD,
  "platform/updateQueued",
]);

const SESSION_SETTING_METHODS = new Set([
  "session/set_config_option",
  "session/set_mode",
  "session/set_model",
]);

const DEFAULT_BACKGROUND_WORK_RECHECK_MS = 15 * 1000;

const RUN_TEXT_BYTES_CAP = 1024 * 1024;

const TURN_ERROR_TEXT_CAP = 4 * 1024;

const TAKE_BACK_HISTORY_ATTEMPTS = 8;
const TAKE_BACK_HISTORY_RETRY_MS = 250;

export interface AcpRuntimeStatus {
  idle: boolean;
  backgroundWork: HeldSession[];
}

export interface AcpRuntime {
  attach(
    channel: ClientChannel,
    opts?: { viewer?: boolean; marksSeen?: boolean },
  ): void;
  prestart(): void;
  status(): AcpRuntimeStatus;
  isSessionRunning(sessionId: string): boolean;
  hasSessionWork(sessionId: string): boolean;
  markTurnFailed(sessionId: string): void;
  sessionFrames(sessionId: string): {
    frames: string[];
    truncated: boolean;
    partial: boolean;
  };
  resetSession(sessionId: string): void;
  markSessionCold(sessionId: string): void;
  releaseSession(sessionId: string): void;
  syncSessionSettings(sessionId: string): void;
  holdsSessions(): boolean;
  engagedChannelsFor(sessionId: string): ClientChannel[];
  holdsSession(sessionId: string): boolean;
  resumeQueue(sessionId: string): void;
  refreshEnv(opts: { force: boolean }): void;
  recycleForConfig(): void;
  harnesses(): RunningHarness[];
  pendingRestart(): PendingRestart | null;
  applyPendingRestart(): boolean;
  onPendingRestartChange(cb: () => void): void;
  shutdown(scope?: "process" | "lease"): void;
}

export interface RunningHarness {
  pid: number;
  turnSince: number | null;
}

export interface AcpRuntimeDeps {
  spawnAgent: () => AgentProcess;
  workingDir: string;
  log?: (msg: string) => void;
  orphanTtlMs?: number;
  permissionTtlMs?: () => number | undefined;
  envForceRecycleMs?: number;
  idleReapDelayMs?: number;
  envReadyAtBoot?: boolean;
  warmStartTimeoutMs?: number;
  spawnWorkTimeoutMs?: number;
  beforeSpawn?: () => Promise<void>;
  onPrompt?: () => void;
  beforeFirstPrompt?: (sessionId: string) => Promise<unknown>;
  logBytesCap?: number;
  replayTailEvents?: number;
  transcript?: SessionTranscript;
  controller?: SessionController;
  queues?: PromptQueueStore;
  owns?: (sessionId: string) => boolean;
  originOf?: (channel: ClientChannel) => unknown;
  channelFor?: (origin: unknown) => ClientChannel | null;
  unattended?: (sessionId: string) => boolean;
  harnessLoadTimeoutMs?: number;
  historyProvider?: HistoryProvider;
  sessionCut?: SessionCutProvider;
  harnessForks?: boolean;
  steering?: SessionSteering;
  mcpServerInstructions?: boolean;
  servedSteers?: ServedSteers;
  terminalSessionPins?: () => PlatformSessionOf;
  sessionMetadata?: SessionMetadataStore;
  backgroundWork: BackgroundWorkRegistry;
  backgroundWorkRecheckMs?: number;
  harnessState?: HarnessStatePort;
  presumeIdleMs?: number;
  undeliveredPrompts: UndeliveredPromptStore;
  replayLogs?: ReplayLogs;
  activeTurns: ActiveTurnStore;
  runResults?: RunResultStore;
  sessionMcpServers?: (ref: string) => unknown[];
  onReportableTurnEnded?: (report: ReportableTurn) => void;
  onToolActivity?: (activity: ToolActivity) => void;
  agentRequests: AgentRequestObserver;
  onHarnessExited?: () => void;
  onTurnOutcome?: (
    sessionId: string,
    end: { stopReason: string | null; error: string | null },
  ) => void;
  onChatFormFix?: (sessionId: string, prompt: string) => void;
  sessionSettingFrames?: (sessionId: string) => SessionSettingFrame[];
  modelSettingConfig?: string;
  modeSettingId?: string;
}

export interface SessionSettingFrame {
  method: string;
  params: Record<string, unknown>;
  critical?: boolean;
}

export const SCHEDULE_SURFACE = "schedule";

const INTERRUPT_QUIET_MS = 500;

/**
 * UNIT_BOUNDARY_DESCRIPTION: the surface of a message another of the agent's
 * Sessions sent. Nobody waits on it, and it may join a turn in flight as a
 * typed message does.
 */
export const MESSAGE_SURFACE = "message";

export interface ReportableTurn {
  sessionId: string;
  reportTo: OnceOriginSession;
  reportName: string;
  text: string;
  truncated: boolean;
}

type RewriteRequest = PlatformRewriteFromParams & { sender?: Sender };

interface OrphanedLoad {
  outboundId: number;
  lateTimer: ReturnType<typeof setTimeout> | null;
}

interface OutboundMapping {
  channel: ClientChannel | null;
  originalId: JsonRpcId | null;
  method: string;
  promptSessionId: string | null;
  attachSessionId: string | null;
  platformMeta: PlatformSessionMeta | null;
  rehydrate?: boolean;
  settingSessionId?: string;
  critical?: boolean;
}

export function createAcpRuntime(deps: AcpRuntimeDeps): AcpRuntime {
  const orphanTtlMs = deps.orphanTtlMs ?? DEFAULT_ORPHAN_TTL_MS;
  const logBytesCap = deps.logBytesCap ?? DEFAULT_LOG_BYTES_CAP;
  const envForceRecycleMs =
    deps.envForceRecycleMs ?? DEFAULT_ENV_FORCE_RECYCLE_MS;
  const idleReapDelayMs = deps.idleReapDelayMs ?? 0;
  const backgroundWorkRecheckMs =
    deps.backgroundWorkRecheckMs ?? DEFAULT_BACKGROUND_WORK_RECHECK_MS;
  const warmStartTimeoutMs =
    deps.warmStartTimeoutMs ?? DEFAULT_WARM_START_TIMEOUT_MS;
  const harnessLoadTimeoutMs =
    deps.harnessLoadTimeoutMs ?? DEFAULT_HARNESS_LOAD_TIMEOUT_MS;
  let sessionCloseSupported = true;
  let sessionResumeSupported = false;
  let harnessSteers = false;
  const sessionSteering = (): SessionSteering | null =>
    deps.steering ?? (harnessSteers ? "native" : null);
  const steersByInterrupt = (): boolean => sessionSteering() === "interrupt";
  /**
   * UNIT_BOUNDARY_DESCRIPTION: a harness whose manifest says it steers
   * natively proves it only in its initialize answer, which a harness still
   * starting has not sent. A steer that arrives meanwhile is not refused as
   * unsupported, which a channel takes as final for its whole conversation:
   * it waits for a steer point like any other, and steers once the answer
   * says the harness can.
   */
  const steeringAwaitsInitialize = (): boolean =>
    deps.steering === "native" && initializeAnswer === null;
  const runtimeSteers = (): boolean =>
    steersByInterrupt() || (sessionSteering() === "native" && harnessSteers);
  const servedSteers = deps.servedSteers ?? createServedSteers();
  const sessionCapabilities = (): SessionCapabilities => {
    const steering = sessionSteering();
    return {
      ...(deps.harnessForks !== undefined && { forks: deps.harnessForks }),
      ...(steering !== null && { steering }),
    };
  };
  const openToolCalls = new Map<string, Set<string>>();
  const steerQuietWindows = new Map<string, number>();
  let steerQuietWindowSeq = 0;
  const generating = new Set<string>();
  const turnSenders = new Map<string, Sender>();
  let sessionForkSupported = false;
  const ownRequests = new Map<number, (frame: unknown) => void>();
  let initializeAnswer: { result?: unknown; error?: unknown } | null = null;
  let initializeWaiters: { channel: ClientChannel; id: unknown }[] | null =
    null;
  let initializeInFlight: number | null = null;
  let framesAwaitingInitialize: unknown[] | null = null;
  const engagedSessions = new Map<ClientChannel, Set<string>>();
  const nonViewerChannels = new Set<ClientChannel>();
  const unseeingChannels = new Set<ClientChannel>();
  const outboundIdToClient = new Map<number, OutboundMapping>();

  function mapOutbound(
    id: number,
    mapping: Partial<OutboundMapping> & { method: string },
  ): number {
    outboundIdToClient.set(id, {
      channel: null,
      originalId: null,
      promptSessionId: null,
      attachSessionId: null,
      platformMeta: null,
      ...mapping,
    });
    return id;
  }

  function submitPrompt(
    frame: unknown,
    submission: Omit<PromptSubmission, "frame">,
  ): PromptFate {
    const fate = promptScheduler.submit({ ...submission, frame });
    if (fate !== "refused") return fate;
    outboundIdToClient.delete(submission.outboundId);
    return fate;
  }
  let waitingAttaches = 0;

  function engagedChannelsFor(sessionId: string): ClientChannel[] {
    const channels: ClientChannel[] = [];
    for (const [channel, sessions] of engagedSessions) {
      if (sessions.has(sessionId)) channels.push(channel);
    }
    return channels;
  }

  const isMachineSession = (sessionId: string): boolean => {
    const meta = deps.sessionMetadata?.get(sessionId)?.meta;
    return (
      meta?.type === SessionType.ScheduleCron ||
      meta?.type === SessionType.ScheduleOnce ||
      Boolean(meta?.scheduleId)
    );
  };

  let shuttingDown = false;
  let processExiting = false;
  let harnessGone: string | null = null;
  const teardownCause = (reason: HarnessTeardownReason): string | null => {
    if (reason === "shutdown") return null;
    if (reason !== "agent-exited") return teardownCloseByReason[reason].message;
    const cause = lease.lastExitCause();
    return cause ? `the harness exited (${cause})` : "the harness exited";
  };

  const autonomousTurns = createAutonomousTurns({
    onStarted: (sessionId, turnId) => {
      deps.sessionMetadata?.clearFailed(sessionId);
      announceTurnStart(sessionId, undefined, undefined, turnId);
    },
    onEnded: (sessionId, turnId) =>
      transcript.append(
        sessionId,
        JSON.stringify(
          buildPlatformTurnEndedNotification({ sessionId, turnId }),
        ),
      ),
  });

  const localCommandEchoes = createLocalCommandEchoes();

  const heldRuns = new Map<
    string,
    { promptId: string | null; stopReason: string | null; cancelled: boolean }
  >();

  const harnessActivity = createHarnessActivity({
    onBusy: (sessionId) => {
      if (!promptScheduler.hasTurnInFlight(sessionId))
        deps.activeTurns.record(sessionId);
    },
    onIdle: (sessionId) => {
      finishHeldRun(sessionId);
      if (!promptScheduler.hasTurnInFlight(sessionId))
        deps.activeTurns.remove(sessionId);
      maybeCloseIdleSession(sessionId);
      checkPendingRestart();
      lease.maybeRecycle();
    },
    mayPresumeIdle: (sessionId) =>
      !promptScheduler.hasTurnInFlight(sessionId) &&
      !pendingRequests.hasFor(sessionId) &&
      !deps.backgroundWork.hasWork(sessionId),
    ...(deps.presumeIdleMs !== undefined && {
      presumeIdleMs: deps.presumeIdleMs,
    }),
    log: (msg) => deps.log?.(msg),
  });

  function markTurnFailed(sessionId: string): void {
    if (promptScheduler.hasTurnInFlight(sessionId)) return;
    deps.sessionMetadata?.markFailed(sessionId);
  }

  function finishHeldRun(sessionId: string): void {
    const held = heldRuns.get(sessionId);
    if (held === undefined) return;
    heldRuns.delete(sessionId);
    finishRun(
      sessionId,
      held.promptId,
      held.cancelled ? "cancelled" : held.stopReason,
    );
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a harness may refuse every request until it has
   * answered its first initialize, as Bob does. While a forwarded initialize is
   * unanswered, every other frame waits here in order and goes to the harness
   * right after the answer. Each waiting request already has its outbound
   * mapping, so a teardown before the answer answers it like any request the
   * harness never answered. The hold ends on the answer to that initialize's
   * id, not on its outbound mapping, which a client that leaves before the
   * answer takes away.
   */
  function sendToHarness(frame: unknown): boolean {
    const outgoing = deps.harnessState?.request(frame) ?? frame;
    if (framesAwaitingInitialize !== null) {
      framesAwaitingInitialize.push(outgoing);
      return true;
    }
    const sent = lease.send(outgoing);
    if (
      sent &&
      isNonNullObject(outgoing) &&
      outgoing.method === "initialize" &&
      typeof outgoing.id === "number"
    ) {
      initializeInFlight = outgoing.id;
      framesAwaitingInitialize = [];
    }
    return sent;
  }

  function releaseFramesAwaitingInitialize(): void {
    const waiting = framesAwaitingInitialize ?? [];
    initializeInFlight = null;
    framesAwaitingInitialize = null;
    for (const frame of waiting) lease.send(frame);
  }

  function dropHarnessWork(sessionId: string): void {
    const held = heldRuns.get(sessionId);
    if (held) {
      heldRuns.delete(sessionId);
      recordRun(sessionId, held.promptId, null);
    }
    if (!harnessActivity.isBusy(sessionId)) return;
    harnessActivity.forget(sessionId);
    if (!promptScheduler.hasTurnInFlight(sessionId))
      deps.activeTurns.remove(sessionId);
  }

  const leaseToken = {};
  const queueStore = deps.queues ?? createPromptQueueStore();
  const promptScheduler = createPromptScheduler({
    sendToAgent: (frame) => sendToHarness(frame),
    queues: queueStore.view(deps.owns ?? (() => true)),
    bind: (entry) => bindHere(entry),
    whenLogged: (sessionId, send) => whenLogged(sessionId, send),
    modeRoleOf: (entry) => entry.modeRole ?? null,
    onTurnStarted: ({
      sessionId,
      unattended,
      typed,
      channel,
      promptId,
      queuedAt,
      sentAt,
      frame,
      sender,
    }) => {
      harnessOpen.add(sessionId);
      autonomousTurns.end(sessionId);
      finishHeldRun(sessionId);
      interruptSteers.onTurnStarted(sessionId);
      generating.add(sessionId);
      localCommandEchoes.start(sessionId, typed);
      const turnId = promptScheduler.activeTurnId(sessionId);
      if (turnId !== null) chatFormChecks.start(sessionId, turnId, typed);
      const echoId = promptId ?? randomUUID();
      appendUserPromptToLog(
        sessionId,
        typed,
        queuedAt === undefined ? channel : null,
        echoId,
      );
      announceTurnStart(sessionId, sender, promptId ?? undefined, turnId);
      deps.sessionMetadata?.clearFailed(sessionId);
      if (sender !== undefined) recordSender(sessionId, echoId, sender);
      deps.activeTurns.record(
        sessionId,
        deps.sessionMetadata?.get(sessionId)?.unstored === true
          ? undeliveredOf(echoId, frame, sentAt ?? new Date().toISOString())
          : undefined,
      );
      if (unattended === true) {
        const at = deps.sessionMetadata?.startRun(sessionId);
        if (at) announceRunStart(sessionId, at);
      }
      checkPendingRestart();
    },
    canSteer: () => runtimeSteers(),
    steersByInterrupt: () => steersByInterrupt(),
    atSteerPoint: (sessionId) =>
      !generating.has(sessionId) &&
      !(openToolCalls.get(sessionId)?.size ?? 0) &&
      !steerQuietWindows.has(sessionId),
    steer: (entry, batch) =>
      steersByInterrupt()
        ? interruptSteers.steer(entry, batch)
        : steerIntoTurn(entry),
    onSteered: (
      {
        sessionId,
        typed,
        channel,
        promptId,
        outboundId,
        originalId,
        queuedAt,
        sender,
      },
      turnEnded,
    ) => {
      outboundIdToClient.delete(outboundId);
      const echoId = promptId ?? randomUUID();
      appendUserPromptToLog(
        sessionId,
        typed,
        queuedAt === undefined ? channel : null,
        echoId,
        { steered: true },
      );
      if (sender !== undefined) recordSender(sessionId, echoId, sender);
      if (turnEnded) answerSteered({ channel, originalId }, null);
    },
    onQueueChanged: (sessionId) => announceQueue(sessionId),
    onTurnEnded: (sessionId) => {
      turnSenders.delete(sessionId);
      if (shuttingDown) return;
      deps.sessionMetadata?.finishRun(sessionId);
      if (!harnessActivity.isBusy(sessionId))
        deps.activeTurns.remove(sessionId);
      checkPendingRestart();
    },
    onTurnInterrupted: (sessionId, turn) => {
      turnSenders.delete(sessionId);
      if (harnessGone) {
        deps.onTurnOutcome?.(sessionId, {
          stopReason: null,
          error: `${harnessGone} mid-turn`,
        });
        markTurnFailed(sessionId);
      }
      const unstoredPrompt = processExiting
        ? undefined
        : deps.activeTurns.promptOf(sessionId);
      if (unstoredPrompt)
        deps.undeliveredPrompts.remember(sessionId, [unstoredPrompt]);
      if (!turn.runPrompt && !isRunSession(sessionId)) return;
      recordRun(sessionId, turn.promptId, null);
    },
    canStart: ({ sessionId }) =>
      !harnessCold(sessionId) && !registeringSessions.has(sessionId),
    sessionLoaded: (sessionId) => !harnessCold(sessionId),
    onQueueDropped(sessionId, dropped, cause) {
      const droppedAt = new Date().toISOString();
      for (const entry of dropped)
        recordQueue(sessionId, entry.promptId, "undelivered");
      deps.undeliveredPrompts.remember(
        sessionId,
        dropped.map((entry) =>
          undeliveredOf(
            entry.promptId ?? randomUUID(),
            entry.frame,
            entry.sentAt ?? droppedAt,
          ),
        ),
      );
      deps.log?.(
        `${String(dropped.length)} queued prompt(s) for ${sessionId} undelivered: ${cause}`,
      );
      if (harnessGone)
        deps.onTurnOutcome?.(sessionId, {
          stopReason: null,
          error: `${harnessGone} before it took the prompt`,
        });
      const harnessRefused = match(cause)
        .with("harness-refused", () => true)
        .with("session-forgotten", "scheduler-cleared", () => false)
        .exhaustive(() => false);
      if (harnessGone || harnessRefused) markTurnFailed(sessionId);
    },
  });

  const interruptSteers = createInterruptSteers({
    sendToHarness,
    nextOutboundId: () => nextOutboundId++,
    continueTurn(sessionId, outboundId, client) {
      mapOutbound(outboundId, {
        channel: client.channel,
        originalId: client.originalId,
        method: "session/prompt",
        promptSessionId: sessionId,
      });
      promptScheduler.restartTurn(sessionId, outboundId);
      generating.add(sessionId);
    },
    resolveSteer: (sessionId, outcome) =>
      promptScheduler.resolveSteer(sessionId, outcome),
    openToolCalls: (sessionId) => [...(openToolCalls.get(sessionId) ?? [])],
    cancelApprovals: (sessionId) => pendingRequests.cancelApprovals(sessionId),
    closeCutToolCalls(sessionId, toolCallIds) {
      deps.sessionMetadata?.recordCutToolCalls(sessionId, toolCallIds);
      for (const toolCallId of toolCallIds) {
        const frame = cutToolCallFrame(sessionId, toolCallId);
        transcript.append(
          sessionId,
          JSON.stringify(frame),
          promptScheduler.activeTurnId(sessionId),
        );
        trackSteerPoint(sessionId, frame);
      }
    },
    rememberUndelivered: (sessionId, id, frame, sentAt) =>
      deps.undeliveredPrompts.remember(sessionId, [
        undeliveredOf(id, frame, sentAt ?? new Date().toISOString()),
      ]),
    forgetUndelivered: (sessionId, id) => {
      deps.undeliveredPrompts.forget(sessionId, id);
    },
    log: (msg) => deps.log?.(msg),
  });

  const sessionIsRunning = (sessionId: string): boolean =>
    promptScheduler.hasTurnInFlight(sessionId);

  const transcript =
    deps.transcript ??
    createSessionTranscript({
      logBytesCap,
      replayTailEvents: deps.replayTailEvents ?? DEFAULT_REPLAY_TAIL_EVENTS,
      engagedChannelsFor,
      ...(deps.replayLogs && { files: deps.replayLogs }),
      onChange: (sessionId, holds) =>
        controller.transcriptChanged(sessionId, holds),
      ...(deps.log && { log: deps.log }),
    });
  const controller =
    deps.controller ??
    createSessionController({
      holds: (sessionId) => transcript.metadataOf(sessionId).cached,
      deleted: (sessionId) =>
        deps.sessionMetadata?.isTombstoned(sessionId) === true,
      ...(deps.log && { log: deps.log }),
    });

  const pendingRequests = createPendingAgentRequests({
    orphanTtlMs,
    permissionTtlMs: () => deps.permissionTtlMs?.() ?? orphanTtlMs,
    channelsFor(sessionId) {
      return sessionId === null
        ? [...engagedSessions.keys()]
        : engagedChannelsFor(sessionId);
    },
    sendToAgent(frame) {
      sendToHarness(frame);
    },
    onExpired() {
      lease.maybeRecycle();
    },
    observer: deps.agentRequests,
  });

  let nextOutboundId = 1;

  const toolActivityIn = createToolActivityReader();
  const bootstrap = createSessionBootstrap({
    transcript,
    capabilities: sessionCapabilities,
    turnInFlight(sessionId) {
      return promptScheduler.hasTurnInFlight(sessionId);
    },
    turnStartedAt(sessionId) {
      const at = promptScheduler.turnStartedAt(sessionId);
      return at === null ? undefined : new Date(at).toISOString();
    },
    interruption(sessionId) {
      if (promptScheduler.hasTurnInFlight(sessionId)) return undefined;
      return deps.activeTurns
        .leftovers()
        .find((m) => m.sessionId === sessionId);
    },
    undeliveredFor(sessionId) {
      return deps.undeliveredPrompts.readFor(sessionId);
    },
    settleUnstored(sessionId) {
      if (deps.sessionMetadata?.get(sessionId)?.unstored !== true) return null;
      if (promptScheduler.hasWork(sessionId)) return null;
      const cut = deps.activeTurns
        .leftovers()
        .find((m) => m.sessionId === sessionId);
      if (cut?.prompt)
        deps.undeliveredPrompts.remember(sessionId, [cut.prompt]);
      if (cut) deps.activeTurns.remove(sessionId);
      const undelivered = deps.undeliveredPrompts.readFor(sessionId);
      if (undelivered.length === 0) retireSession(sessionId);
      return undelivered;
    },
    queueOf(sessionId) {
      return promptScheduler.listing(sessionId);
    },
    supersededFor(sessionId) {
      return [...(supersededEchoes.get(sessionId) ?? [])];
    },
    runStartsOf(sessionId) {
      return deps.sessionMetadata?.runStartsOf(sessionId) ?? [];
    },
    attributionOf(sessionId) {
      return {
        senders: deps.sessionMetadata?.sendersOf(sessionId) ?? [],
        verdicts: deps.sessionMetadata?.verdictsOf(sessionId) ?? [],
      };
    },
    turnSenderOf(sessionId) {
      return turnSenders.get(sessionId);
    },
    engage(channel, sessionId) {
      engage(channel, sessionId);
    },
    openLoadRoute(sessionId) {
      return mapOutbound(nextOutboundId++, {
        method: "session/load",
        attachSessionId: sessionId,
      });
    },
    sendToAgent(frame) {
      sendToHarness(frame);
    },
    workingDir: deps.workingDir,
    loadTimeoutMs: harnessLoadTimeoutMs,
    log(msg) {
      deps.log?.(msg);
    },
    historyProvider: deps.replayLogs
      ? withReplayLog({
          files: deps.replayLogs,
          ...(deps.historyProvider && { inner: deps.historyProvider }),
          pageBytes: logBytesCap,
          unstored: (sessionId) =>
            deps.sessionMetadata?.get(sessionId)?.unstored === true,
          onSource: (sessionId, source, positions, older, epoch) =>
            transcript.fillSource(sessionId, source, positions, older, epoch),
          onWaiting: (sessionId, waiting) =>
            waitingBeforeRebuild.set(sessionId, waiting),
          log: deps.log ?? (() => {}),
        })
      : deps.historyProvider,
    historyPageFrames: deps.replayTailEvents ?? DEFAULT_REPLAY_TAIL_EVENTS,
    onProviderServed(sessionId) {
      markHarnessCold(sessionId);
      deps.sessionMetadata?.markStored(sessionId);
    },
    harnessLoadOrphaned(sessionId) {
      return orphanedHarnessLoads.has(sessionId);
    },
    onLoadOrphaned(sessionId, outboundId) {
      orphanLoad(sessionId, outboundId);
    },
    onFillStarted: (sessionId) => controller.fillStarted(sessionId),
    ...(deps.replayLogs && { files: deps.replayLogs }),
    onFillEnded: (sessionId, filled) => {
      controller.fillEnded(sessionId, filled);
      if (filled) restoreQueue(sessionId);
    },
    mcpServersFor,
  });

  const idleReapTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /**
   * UNIT_BOUNDARY_DESCRIPTION: a Session is cold in this lease when it was
   * marked cold (served from history, reset, lost or closed by the harness),
   * or when the agent's one Session Transcript holds it and this lease's
   * harness has not opened it: the transcript kept it after an idle close, or
   * another lease ran it. A load is served from the transcript, and the next
   * prompt opens the Session in the harness first.
   */
  const harnessColdSessions = new Set<string>();
  const harnessOpen = new Set<string>();
  const harnessCold = (sessionId: string): boolean =>
    harnessColdSessions.has(sessionId) ||
    (!harnessOpen.has(sessionId) && transcript.metadataOf(sessionId).cached);
  function markHarnessCold(sessionId: string): void {
    harnessColdSessions.add(sessionId);
    harnessOpen.delete(sessionId);
  }
  const registeringSessions = new Set<string>();
  /**
   * UNIT_BOUNDARY_DESCRIPTION: a new Session's first prompt waits in the
   * Prompt Scheduler until beforeFirstPrompt settles, which the runtime uses
   * to let the Session directory learn the Session before its first model
   * call is metered. Settings still go out meanwhile, as they call no model.
   */
  function holdFirstPrompt(sessionId: string): void {
    const wait = deps.beforeFirstPrompt?.(sessionId);
    if (!wait) return;
    registeringSessions.add(sessionId);
    void wait
      .catch(() => {})
      .finally(() => {
        registeringSessions.delete(sessionId);
        promptScheduler.onSessionReady(sessionId);
      });
  }
  const appliedSettings = new Map<string, Map<string, string>>();
  const settingsChannel: ClientChannel = {
    send() {},
    close() {},
    isOpen: () => true,
    onMessage() {},
    onClose() {},
  };
  const turnModels = new Map<string, string>();
  const chatFormChecks = createChatFormChecks();
  const runTextBuffers = new Map<
    string,
    { text: string; truncated: boolean }
  >();

  function isRunSession(sessionId: string): boolean {
    const meta = deps.sessionMetadata?.get(sessionId)?.meta;
    return (
      meta?.type === SessionType.CliRun ||
      meta?.reportTo !== undefined ||
      meta?.reportToSession !== undefined
    );
  }

  const unconfirmedRefs = new Map<string, string>();

  function refFor(sessionId: string): string {
    const entry = deps.sessionMetadata?.get(sessionId);
    if (entry?.meta.ref) return entry.meta.ref;
    if (entry) {
      const ref = randomUUID();
      deps.sessionMetadata?.set(sessionId, { ...entry.meta, ref });
      return ref;
    }
    const ref = unconfirmedRefs.get(sessionId) ?? randomUUID();
    unconfirmedRefs.set(sessionId, ref);
    return ref;
  }

  function settleUnconfirmedRef(sessionId: string, attached: boolean): void {
    const ref = unconfirmedRefs.get(sessionId);
    if (ref === undefined) return;
    unconfirmedRefs.delete(sessionId);
    if (!attached || !deps.sessionMetadata) return;
    const current = deps.sessionMetadata.get(sessionId)?.meta;
    deps.sessionMetadata.set(sessionId, { ...current, ref });
  }

  function mcpServersFor(sessionId: string): unknown[] {
    return deps.sessionMcpServers?.(refFor(sessionId)) ?? [];
  }

  function reportTurnEnd(
    sessionId: string,
    buffer: { text: string; truncated: boolean } | undefined,
  ): void {
    const meta = deps.sessionMetadata?.get(sessionId)?.meta;
    if (!meta) return;
    const { reportTo, reportToSession, reportName, ...rest } = meta;
    const target: OnceOriginSession | undefined = reportToSession
      ? { sessionId: reportToSession }
      : reportTo
        ? { sessionRef: reportTo }
        : undefined;
    if (!target) return;
    deps.sessionMetadata?.set(sessionId, rest);
    deps.onReportableTurnEnded?.({
      sessionId,
      reportTo: target,
      reportName: reportName ?? "one-time task",
      text: buffer?.text ?? "",
      truncated: buffer?.truncated ?? false,
    });
  }

  function recordRun(
    sessionId: string,
    promptId: string | null,
    stopReason: string | null,
  ): { text: string; truncated: boolean } | undefined {
    const buffer = runTextBuffers.get(sessionId);
    runTextBuffers.delete(sessionId);
    deps.runResults?.record(sessionId, {
      promptId,
      stopReason,
      finalText: buffer?.text ?? "",
      truncated: buffer?.truncated ?? false,
      endedAt: new Date().toISOString(),
    });
    return buffer;
  }

  function finishRun(
    sessionId: string,
    promptId: string | null,
    stopReason: string | null,
  ): void {
    reportTurnEnd(sessionId, recordRun(sessionId, promptId, stopReason));
    transcript.append(
      sessionId,
      JSON.stringify(
        buildPlatformRunEndedNotification({
          sessionId,
          ...(promptId !== null && { promptId }),
          ...(stopReason !== null && { stopReason }),
        }),
      ),
    );
  }

  function accumulateRunText(sessionId: string, text: string): void {
    const buffer = runTextBuffers.get(sessionId) ?? {
      text: "",
      truncated: false,
    };
    if (buffer.truncated) return;
    if (buffer.text.length + text.length > RUN_TEXT_BYTES_CAP) {
      buffer.text += text.slice(0, RUN_TEXT_BYTES_CAP - buffer.text.length);
      buffer.truncated = true;
    } else {
      buffer.text += text;
    }
    runTextBuffers.set(sessionId, buffer);
  }
  const supersededEchoes = new Map<string, Set<string>>();
  const cuttingSessions = new Set<string>();

  function supersedeEcho(sessionId: string, id: string): void {
    const ids = supersededEchoes.get(sessionId) ?? new Set<string>();
    ids.add(id);
    supersededEchoes.set(sessionId, ids);
  }
  const rehydratingSessions = new Set<string>();
  const rehydrateTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const rehydrateLoadIds = new Map<string, number>();
  const orphanedHarnessLoads = new Map<string, OrphanedLoad>();

  function orphanLoad(sessionId: string, outboundId: number): void {
    const previous = orphanedHarnessLoads.get(sessionId)?.lateTimer;
    if (previous) clearTimeout(previous);
    deps.log?.(
      `harness left session/load for ${sessionId} unanswered; ` +
        `suppressing its frames and recycling the harness unless it ` +
        `answers within ${harnessLoadTimeoutMs}ms`,
    );
    const orphan: OrphanedLoad = {
      outboundId,
      lateTimer: setTimeout(() => {
        orphan.lateTimer = null;
        deps.log?.(`harness still owes session/load for ${sessionId}`);
        lease.requestRecycle();
      }, harnessLoadTimeoutMs),
    };
    orphanedHarnessLoads.set(sessionId, orphan);
  }

  function settleOrphanedLoad(
    sessionId: string | null,
    outboundId: number,
  ): boolean {
    if (sessionId === null) return false;
    const orphan = orphanedHarnessLoads.get(sessionId);
    if (orphan?.outboundId !== outboundId) return false;
    if (orphan.lateTimer) clearTimeout(orphan.lateTimer);
    orphanedHarnessLoads.delete(sessionId);
    deps.log?.(`orphaned session/load for ${sessionId} answered late; dropped`);
    if ([...orphanedHarnessLoads.values()].every((o) => o.lateTimer !== null))
      lease.cancelRecycleRequest();
    bootstrap.harnessLoadFreed(sessionId);
    return true;
  }

  function startHarnessRehydrate(sessionId: string): void {
    if (cuttingSessions.has(sessionId)) return;
    rehydratingSessions.add(sessionId);
    rehydrateTimers.set(
      sessionId,
      setTimeout(() => {
        if (!rehydratingSessions.has(sessionId)) return;
        deps.log?.(`rehydrate of ${sessionId} timed out`);
        const pendingLoadId = rehydrateLoadIds.get(sessionId);
        finishHarnessRehydrate(sessionId, {
          error: {
            code: -32000,
            message: "the harness did not answer the session load in time",
          },
        });
        if (pendingLoadId !== undefined) orphanLoad(sessionId, pendingLoadId);
      }, harnessLoadTimeoutMs),
    );
    rehydrateLoadIds.set(sessionId, nextOutboundId);
    const method = sessionResumeSupported ? "session/resume" : "session/load";
    const outboundId = mapOutbound(nextOutboundId++, {
      method,
      attachSessionId: sessionId,
      rehydrate: true,
    });
    sendToHarness(
      rewriteCwd(
        {
          jsonrpc: "2.0",
          id: outboundId,
          method,
          params: { sessionId, cwd: ".", mcpServers: mcpServersFor(sessionId) },
        },
        deps.workingDir,
      ),
    );
  }

  function finishHarnessRehydrate(sessionId: string, frame: unknown): void {
    const timer = rehydrateTimers.get(sessionId);
    if (timer) clearTimeout(timer);
    rehydrateTimers.delete(sessionId);
    rehydrateLoadIds.delete(sessionId);
    rehydratingSessions.delete(sessionId);
    const error = (frame as { error?: unknown }).error;
    if (error === undefined) {
      harnessColdSessions.delete(sessionId);
      harnessOpen.add(sessionId);
      appliedSettings.delete(sessionId);
      syncSettings(sessionId);
      promptScheduler.onSessionReady(sessionId);
      return;
    }
    promptScheduler.refuseQueue(sessionId, rehydrateFailureMessage(error));
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a harness may refuse a model name it has not
   * listed yet (Claude Code lists the router's catalog lazily, and loading it
   * can take longer than one short wait), so a critical setting is sent again
   * after each of a few growing waits; a refusal after the last one answers
   * the queued prompts with the harness's own reason rather than running
   * them on a substitute. The refused value is forgotten, so the next prompt
   * asks again until the model changes.
   */
  const criticalRetries = new Map<string, number>();
  const CRITICAL_RETRY_DELAYS_MS = [2_000, 4_000, 8_000, 16_000];
  function retryCriticalSetting(
    sessionId: string,
    mapping: OutboundMapping,
    outboundId: number,
    error: { message?: unknown; data?: unknown },
  ): boolean {
    const key = `${sessionId}:${mapping.method}`;
    const tried = criticalRetries.get(key) ?? 0;
    const delay = CRITICAL_RETRY_DELAYS_MS[tried];
    if (delay !== undefined) {
      criticalRetries.set(key, tried + 1);
      const timer = setTimeout(() => {
        const applied = appliedSettings.get(sessionId);
        for (const [k] of applied ?? [])
          if (k.startsWith(mapping.method)) applied?.delete(k);
        syncSettings(sessionId, true);
        promptScheduler.onSettingResponse(sessionId, outboundId);
      }, delay);
      timer.unref?.();
      return true;
    }
    criticalRetries.delete(key);
    const applied = appliedSettings.get(sessionId);
    for (const [k] of applied ?? [])
      if (k.startsWith(mapping.method)) applied?.delete(k);
    const details =
      error.data !== null &&
      typeof error.data === "object" &&
      typeof (error.data as { details?: unknown }).details === "string"
        ? (error.data as { details: string }).details
        : null;
    promptScheduler.refuseQueue(
      sessionId,
      `The harness refused the session's model: ${details ?? String(error.message ?? "unknown error")}`,
      { platform: { reason: MODEL_REFUSED_BY_HARNESS_REASON } },
    );
    return false;
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: whether a mode the harness reports is the answer
   * to work the runtime still owes rather than the session taking a mode. Only
   * sent work can have caused a report, and only work the runtime reconciles
   * makes the report its own — a derived mode, or a model whose answer carries a
   * reconciled mode. A mode someone chose and has not sent yet is newer than the
   * report, so it is not saved over either. A frame that has not reached the
   * harness cannot have caused anything: two settings that name the same mode
   * are not the same event.
   */
  function modeReportIsRuntimeWork(sessionId: string): boolean {
    return promptScheduler.modeWork(sessionId).some((work) => {
      if (work.sent) return work.role === "reconcile";
      return work.role === "owner";
    });
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a mode the session took while the runtime still
   * had a mode queued behind its turn makes that frame obsolete: it was sent
   * before the session held this mode, and sending it would undo the mode once
   * the turn ends. Only a mode the runtime reconciles is dropped, never one the
   * owner chose; the queued model change stays, since the owner asked for it and
   * the mode survives it. A dropped frame's answer mapping goes with it, so an
   * unsent frame cannot hold the process open.
   */
  function dropQueuedModeWork(sessionId: string): void {
    const dropped = promptScheduler.dropQueuedSettings(
      sessionId,
      (entry) =>
        entry.modeRole === "reconcile" &&
        (entry.frame as { method?: unknown }).method === "session/set_mode",
    );
    for (const entry of dropped) {
      appliedSettings
        .get(sessionId)
        ?.delete(settingKeyOf(entry.frame as SessionSettingFrame));
      outboundIdToClient.delete(entry.outboundId);
    }
  }

  function syncSettings(sessionId: string, first = false): void {
    if (harnessCold(sessionId) || !transcript.metadataOf(sessionId).cached)
      return;
    const applied = appliedSettings.get(sessionId) ?? new Map<string, string>();
    appliedSettings.set(sessionId, applied);
    const block: PromptSubmission[] = [];
    const chosenMode =
      deps.sessionMetadata?.get(sessionId)?.meta.settings?.[
        deps.modeSettingId ?? ""
      ];
    for (const frame of deps.sessionSettingFrames?.(sessionId) ?? []) {
      const { method, params } = frame;
      const key = settingKeyOf(frame);
      const value = JSON.stringify(params);
      if (applied.get(key) === value) continue;
      applied.set(key, value);
      const role = modeRoleOfFrame(
        { method, params },
        deps.modelSettingConfig,
        deps.modeSettingId,
        chosenMode,
        false,
      );
      const outboundId = mapOutbound(nextOutboundId++, {
        channel: settingsChannel,
        method,
        settingSessionId: sessionId,
        ...(frame.critical && { critical: true }),
      });
      block.push({
        sessionId,
        channel: settingsChannel,
        outboundId,
        originalId: outboundId,
        frame: { jsonrpc: "2.0", id: outboundId, method, params },
        promptId: null,
        unattended: true,
        modeRole: role ?? undefined,
      });
    }
    promptScheduler.submitSettings(block, first);
  }

  const teardownCloseByReason: Record<
    HarnessTeardownReason,
    { code: number; message: string }
  > = {
    "agent-exited": { code: 1011, message: "agent exited" },
    "config-recycle": {
      code: 1011,
      message: "agent recycled for config change",
    },
    "env-recycle": { code: 1011, message: "agent recycled for env change" },
    "harness-unresponsive": {
      code: 1011,
      message: "agent restarted after it stopped answering",
    },
    shutdown: { code: 1000, message: "shutdown" },
  };

  function teardownRuntime(reason: HarnessTeardownReason): void {
    shuttingDown = reason === "shutdown";
    const close = teardownCloseByReason[reason];
    const unanswered = [
      ...unansweredCalls().map((m) => ({
        channel: m.channel,
        id: m.originalId,
      })),
      ...(initializeWaiters ?? []),
    ];
    for (const { channel, id } of unanswered) {
      if (!channel) continue;
      sendToChannel(
        channel,
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32000,
            message:
              reason === "agent-exited"
                ? (teardownCause(reason) ?? close.message)
                : close.message,
          },
        }),
      );
    }
    outboundIdToClient.clear();
    for (const channel of engagedSessions.keys()) {
      channel.close(close.code, close.message);
      transcript.dropChannel(channel);
    }
    engagedSessions.clear();
    if (!deps.transcript) transcript.clear();
    bootstrap.clear();
    pendingRequests.clear();
    for (const t of idleReapTimers.values()) clearTimeout(t);
    idleReapTimers.clear();
    for (const t of rehydrateTimers.values()) clearTimeout(t);
    rehydrateTimers.clear();
    rehydrateLoadIds.clear();
    for (const { lateTimer } of orphanedHarnessLoads.values())
      if (lateTimer) clearTimeout(lateTimer);
    orphanedHarnessLoads.clear();
    harnessGone = teardownCause(reason);
    if (!shuttingDown)
      for (const sessionId of new Set([
        ...heldRuns.keys(),
        ...harnessActivity.busySessions(),
      ])) {
        if (harnessGone && !promptScheduler.hasTurnInFlight(sessionId)) {
          deps.onTurnOutcome?.(sessionId, {
            stopReason: null,
            error: `${harnessGone} in its Autonomous Turn`,
          });
          markTurnFailed(sessionId);
        }
        dropHarnessWork(sessionId);
      }
    heldRuns.clear();
    harnessActivity.clear();
    interruptSteers.clear();
    promptScheduler.clear();
    autonomousTurns.clear();
    localCommandEchoes.clear();
    runTextBuffers.clear();
    chatFormChecks.clear();
    openToolCalls.clear();
    generating.clear();
    turnModels.clear();
    harnessColdSessions.clear();
    harnessOpen.clear();
    appliedSettings.clear();
    rehydratingSessions.clear();
    harnessGone = null;
    sessionCloseSupported = true;
    sessionResumeSupported = false;
    harnessSteers = false;
    sessionForkSupported = false;
    const unansweredOwn = [...ownRequests.values()];
    ownRequests.clear();
    for (const reply of unansweredOwn)
      reply({
        error: {
          code: -32000,
          message: teardownCause(reason) ?? "the harness went down",
        },
      });
    initializeAnswer = null;
    initializeWaiters = null;
    initializeInFlight = null;
    framesAwaitingInitialize = null;
    deps.backgroundWork.clear();
    if (reason === "agent-exited") deps.onHarnessExited?.();
  }

  function unansweredCalls(): OutboundMapping[] {
    return [...outboundIdToClient.values()].filter(
      (m) => m.promptSessionId === null && m.originalId !== null,
    );
  }

  function describeBusy(): string {
    const waiting = promptScheduler.waitingWork();
    return (
      `${promptScheduler.activeTurnCount()} turn(s), ` +
      `${waiting.queuedPrompts} queued prompt(s), ` +
      `${waiting.steers} steer(s) in flight, ` +
      `${waiting.settings} session setting(s) not yet applied, ` +
      `${pendingRequests.size()} pending request(s), ` +
      `${unansweredCalls().length} call(s) in flight, ` +
      `${harnessActivity.busySessions().length} harness turn(s) after a prompt, ` +
      `${deps.backgroundWork.held().length} background hold(s)`
    );
  }

  function taskCount(sessions: HeldSession[]): number {
    return sessions.reduce((n, held) => n + held.items.length, 0);
  }

  function keptTaskCount(): number {
    return taskCount(deps.backgroundWork.held());
  }

  const pendingRestartListeners: (() => void)[] = [];
  let lastPendingRestart = "null";

  function pendingRestart(): PendingRestart | null {
    const pending = lease.pending();
    const blockingTasks = keptTaskCount();
    if (!pending || blockingTasks === 0) return null;
    return {
      reason: pending.reason,
      since: new Date(pending.since).toISOString(),
      blockingTasks,
      stops: {
        tasks: taskCount(deps.backgroundWork.reported()),
        turns: promptScheduler.activeTurnCount(),
      },
    };
  }

  function checkPendingRestart(): void {
    const next = JSON.stringify(pendingRestart());
    if (next === lastPendingRestart) return;
    lastPendingRestart = next;
    for (const cb of pendingRestartListeners) cb();
  }

  const lease = createHarnessLease({
    spawnAgent: deps.spawnAgent,
    onFrame(line) {
      const start = performance.now();
      handleAgentLine(line);
      const ms = performance.now() - start;
      if (ms >= 250) {
        const method =
          (parseFrame(line) as { method?: string } | null)?.method ??
          "response";
        deps.log?.(
          `slow frame ${Math.round(ms)}ms (${line.length}B, ${method})`,
        );
      }
    },
    onTeardown: teardownRuntime,
    busy: runtimeBusy,
    describeBusy,
    envReadyAtBoot: deps.envReadyAtBoot ?? true,
    warmStartTimeoutMs,
    spawnWorkTimeoutMs:
      deps.spawnWorkTimeoutMs ?? DEFAULT_SPAWN_WORK_TIMEOUT_MS,
    envForceRecycleMs,
    keptTasks: keptTaskCount,
    callsInFlight: () => unansweredCalls().length,
    callDrainMs: CALL_DRAIN_MS,
    onPendingChange: () => checkPendingRestart(),
    ...(deps.beforeSpawn ? { beforeSpawn: deps.beforeSpawn } : {}),
    log(msg) {
      deps.log?.(msg);
    },
  });

  function engage(channel: ClientChannel, sessionId: string): void {
    const sessions = engagedSessions.get(channel);
    if (!sessions) return;
    if (sessions.has(sessionId)) return;
    sessions.add(sessionId);
    if (!nonViewerChannels.has(channel) && !unseeingChannels.has(channel))
      deps.sessionMetadata?.recordSeen(sessionId);

    pendingRequests.onEngaged(channel, sessionId);
    promptScheduler.onEngaged(sessionId);
  }

  function hasEngagedChannel(sessionId: string): boolean {
    for (const [channel, sessions] of engagedSessions) {
      if (sessions.has(sessionId) && channel.isOpen()) return true;
    }
    return false;
  }

  function* engagedViewersOf(sessionId: string): Generator<ClientChannel> {
    for (const [channel, sessions] of engagedSessions) {
      if (
        sessions.has(sessionId) &&
        channel.isOpen() &&
        !nonViewerChannels.has(channel)
      )
        yield channel;
    }
  }

  function announceTurnStart(
    sessionId: string,
    sender?: Sender,
    promptId?: string,
    turnId?: string | null,
  ): void {
    if (sender === undefined) turnSenders.delete(sessionId);
    else turnSenders.set(sessionId, sender);
    transcript.append(
      sessionId,
      JSON.stringify(
        buildPlatformTurnStartedNotification({
          sessionId,
          ...(sender !== undefined && { sender }),
          ...(promptId !== undefined && { promptId }),
          ...(turnId !== null && turnId !== undefined && { turnId }),
        }),
      ),
    );
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a prompt's queue record in the Session's log,
   * written when the prompt is accepted and on each change while it waits,
   * so the queue outlives a crash, a restart and a move. A prompt with no id
   * has no record: nothing could match it to the message it becomes.
   */
  function recordQueue(
    sessionId: string,
    promptId: string | null,
    state: "queued" | "edited" | "removed" | "undelivered",
    detail: {
      prompt?: unknown;
      editable?: boolean;
      steerable?: boolean;
      unattended?: boolean;
      sender?: Sender;
      channelRules?: string;
      sentAt?: string;
    } = {},
  ): void {
    if (promptId === null) return;
    transcript.append(
      sessionId,
      JSON.stringify(
        buildPlatformQueueRecordNotification({
          sessionId,
          promptId,
          state,
          at: new Date().toISOString(),
          ...(Array.isArray(detail.prompt) && {
            prompt: detail.prompt as unknown[],
          }),
          ...(detail.editable !== undefined && { editable: detail.editable }),
          ...(detail.steerable !== undefined && {
            steerable: detail.steerable,
          }),
          ...(detail.unattended !== undefined && {
            unattended: detail.unattended,
          }),
          ...(detail.sender !== undefined && { sender: detail.sender }),
          ...(detail.channelRules !== undefined && {
            channelRules: detail.channelRules,
          }),
          ...(detail.sentAt !== undefined && { sentAt: detail.sentAt }),
        }),
      ),
    );
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: when a prompt sent again was first sent, which
   * is its place in the queue. The undelivered record holds that time by this
   * machine's clock. A prompt only its client knows of, one the runtime never
   * took or refused, comes with how long ago the client sent it: an age and
   * not a time, because the client's clock is not this machine's.
   */
  function firstSentAt(
    sessionId: string,
    retryOf: string | null,
    frame: unknown,
  ): string | undefined {
    const record =
      retryOf === null
        ? undefined
        : deps.undeliveredPrompts
            .readFor(sessionId)
            .find((prompt) => prompt.id === retryOf);
    if (record !== undefined) return record.recordedAt;
    const age = platformPromptAgeSchema.safeParse(
      platformOf(frame)?.firstSentMsAgo,
    );
    return age.success
      ? new Date(Date.now() - age.data).toISOString()
      : undefined;
  }

  function whenLogged(sessionId: string, send: () => void): void {
    if (!deps.replayLogs?.isWritable(sessionId)) {
      send();
      return;
    }
    deps.replayLogs.written(sessionId).then(send, send);
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a waiting prompt lives in the agent's one
   * queue store, not in this lease, so the lease that runs it may not be the
   * one that accepted it: a Session moves between leases with its queue, and
   * after a restart a prompt comes back from the log with no lease at all.
   * Before this lease sends a prompt it takes it over: a request id of its
   * own, mapped back to the sender's connection on this lease.
   */
  function bindHere(entry: PromptSubmission): void {
    if (entry.boundTo === leaseToken) return;
    const channel =
      (entry.origin !== undefined && deps.channelFor?.(entry.origin)) ||
      entry.channel;
    const outboundId = nextOutboundId++;
    mapOutbound(outboundId, {
      channel,
      originalId: entry.originalId,
      method: "session/prompt",
      promptSessionId: entry.sessionId,
      platformMeta: null,
    });
    entry.frame = promptFrameFor(
      entry.source ?? entry.frame,
      entry.sessionId,
      outboundId,
    );
    entry.channel = channel;
    entry.outboundId = outboundId;
    entry.boundTo = leaseToken;
  }

  function releaseQueued(sessionId: string): void {
    for (const entry of queueStore.entries(sessionId)) {
      if (entry.boundTo !== leaseToken) continue;
      outboundIdToClient.delete(entry.outboundId);
      entry.boundTo = undefined;
    }
  }

  const waitingBeforeRebuild = new Map<string, WaitingPrompt[]>();
  const detachedChannel: ClientChannel = {
    send: () => {},
    close: () => {},
    isOpen: () => false,
    onMessage: () => {},
    onClose: () => {},
  };

  /**
   * UNIT_BOUNDARY_DESCRIPTION: after a restart the agent's queue is empty and
   * the log holds what waited. The first time a Session is filled after it,
   * its whole Replay Log is scanned for queue records, keeping no other line,
   * since a prompt may have waited behind more output than the fill brings
   * into memory; the prompts
   * the log leaves waiting, and that are not queued or running already, are
   * queued again with no sender, in the order they were sent, and run as
   * their turns come. Their records are already in the log, so none is
   * written twice.
   */
  function restoreQueue(sessionId: string): void {
    const kept = waitingBeforeRebuild.get(sessionId);
    waitingBeforeRebuild.delete(sessionId);
    if (!queueStore.claimRestore(sessionId)) return;
    if (kept !== undefined) {
      requeue(sessionId, kept, true);
      return;
    }
    const whole = deps.replayLogs?.hasFile(sessionId)
      ? deps.replayLogs
          .readAfter(sessionId, 0, {
            maxLines: Number.MAX_SAFE_INTEGER,
            maxBytes: Number.MAX_SAFE_INTEGER,
            keep: (line) =>
              line.includes("platform/queueRecord") ||
              line.includes("user_message_chunk"),
          })
          .catch(() => null)
      : Promise.resolve(null);
    void whole.then((read) => {
      const lines = read
        ? read.lines.map((entry) => entry.line)
        : transcript.lines(sessionId).frames;
      requeue(sessionId, waitingFromLog(lines));
    });
  }

  function requeue(
    sessionId: string,
    found: WaitingPrompt[],
    recordAgain = false,
  ): void {
    const known = new Set(
      queueStore.entries(sessionId).map((entry) => entry.promptId),
    );
    const running = promptScheduler.activeTurnId(sessionId);
    const waiting = found.filter(
      (record) => !known.has(record.promptId) && record.promptId !== running,
    );
    if (waiting.length === 0) return;
    deps.log?.(
      `restored ${String(waiting.length)} queued prompt(s) for ${sessionId} from its log`,
    );
    for (const record of waiting) {
      if (recordAgain)
        recordQueue(sessionId, record.promptId, "queued", {
          sentAt: record.sentAt ?? record.at,
          prompt: record.prompt,
          editable: record.editable,
          steerable: record.steerable,
          unattended: record.unattended,
          ...(record.sender !== undefined && { sender: record.sender }),
          ...(record.channelRules !== undefined && {
            channelRules: record.channelRules,
          }),
        });
      const source = {
        jsonrpc: "2.0",
        id: null,
        method: "session/prompt",
        params: {
          sessionId,
          prompt: record.prompt,
          ...(record.channelRules !== undefined && {
            _meta: { platform: { channelRules: record.channelRules } },
          }),
        },
      };
      promptScheduler.submit({
        sessionId,
        channel: detachedChannel,
        outboundId: -1,
        originalId: null,
        frame: source,
        promptId: record.promptId,
        source,
        typed: record.prompt,
        blocks: queueableBlocks(record.prompt),
        editable: record.editable,
        steerable: record.steerable,
        unattended: record.unattended,
        queuedAt: record.at,
        sentAt: record.sentAt ?? record.at,
        ...(record.sender !== undefined && { sender: record.sender }),
      });
    }
    resumeQueue(sessionId);
  }

  function resumeQueue(sessionId: string): void {
    if (!promptScheduler.hasWork(sessionId)) return;
    if (harnessCold(sessionId)) {
      if (!rehydratingSessions.has(sessionId)) startHarnessRehydrate(sessionId);
      return;
    }
    promptScheduler.onSessionReady(sessionId);
  }

  function recordSender(
    sessionId: string,
    promptId: string,
    sender: Sender,
  ): void {
    const entry = { at: new Date().toISOString(), promptId, sender };
    deps.sessionMetadata?.recordSender(sessionId, entry);
    const line = JSON.stringify(
      buildPlatformSenderRecordedNotification({ sessionId, entry }),
    );
    for (const channel of engagedViewersOf(sessionId)) channel.send(line);
  }

  function recordVerdict(
    answered: { sessionId: string | null; line: string },
    frame: JsonRpcResponse,
  ): void {
    const by = stampedSenderOf(frame.result, "answeredBy");
    if (by === null || answered.sessionId === null) return;
    const verdict = verdictOf(answered.line, frame.result, by);
    if (verdict === null) return;
    const sessionId = answered.sessionId;
    deps.sessionMetadata?.recordVerdict(sessionId, verdict);
    const line = JSON.stringify(
      buildPlatformVerdictRecordedNotification({ sessionId, verdict }),
    );
    for (const channel of engagedViewersOf(sessionId)) channel.send(line);
  }

  function announceRunStart(sessionId: string, at: string): void {
    const line = JSON.stringify(
      buildPlatformRunStartedNotification({ sessionId, at }),
    );
    for (const channel of engagedViewersOf(sessionId)) channel.send(line);
  }

  function promptFrameFor(
    source: unknown,
    sessionId: string,
    outboundId: number,
  ): object {
    const forward = withChannelRules(
      stripPlatformMeta(source),
      deps.mcpServerInstructions
        ? null
        : platformString(source, "channelRules"),
    );
    const framed = isDirectSurface(platformString(source, "surface"))
      ? frameDirectPrompt(forward, deps.sessionMetadata?.get(sessionId)?.meta)
      : forward;
    return rewriteCwd({ ...framed, id: outboundId }, deps.workingDir);
  }

  function updateQueuedPrompt(
    sessionId: string,
    { promptId, prompt }: PlatformUpdateQueuedParams,
    sender: Sender | null,
  ): boolean {
    const updated = promptScheduler.update(sessionId, promptId, (entry) => {
      const source = isNonNullObject(entry.source) ? entry.source : {};
      const params = isNonNullObject(source.params) ? source.params : {};
      const edited = { ...source, params: { ...params, prompt } };
      return {
        source: edited,
        frame: promptFrameFor(edited, sessionId, entry.outboundId),
        typed: prompt,
        blocks: queueableBlocks(prompt),
        sender: sender ?? entry.sender,
      };
    });
    if (updated) recordQueue(sessionId, promptId, "edited", { prompt });
    return updated;
  }

  function answerQueueEdit(
    channel: ClientChannel,
    id: unknown,
    done: boolean,
  ): void {
    sendToChannel(
      channel,
      JSON.stringify(
        done
          ? { jsonrpc: "2.0", id, result: {} }
          : {
              jsonrpc: "2.0",
              id,
              error: {
                code: -32000,
                message: PROMPT_NOT_QUEUED_MESSAGE,
                data: { code: PROMPT_NOT_QUEUED_CODE },
              },
            },
      ),
    );
  }

  function answerSteered(
    { channel, originalId }: Pick<PromptSubmission, "channel" | "originalId">,
    stopReason: string | null,
  ): void {
    if (originalId === null) return;
    sendToChannel(
      channel,
      JSON.stringify({
        jsonrpc: "2.0",
        id: originalId,
        result: { stopReason: stopReason ?? "end_turn" },
      }),
    );
  }

  function trackSteerPoint(sessionId: string, frame: unknown): void {
    if (isAgentOutputChunk(frame)) {
      generating.add(sessionId);
      return;
    }
    const call = toolCallStateOf(frame);
    if (call === null) return;
    const open = openToolCalls.get(sessionId) ?? new Set<string>();
    if (call.started) generating.delete(sessionId);
    if (!call.settled) {
      open.add(call.toolCallId);
      openToolCalls.set(sessionId, open);
      return;
    }
    if (!open.delete(call.toolCallId) && !call.started) return;
    if (open.size > 0) return;
    openToolCalls.delete(sessionId);
    if (!steersByInterrupt()) {
      promptScheduler.onSteerPoint(sessionId);
      return;
    }
    const window = ++steerQuietWindowSeq;
    steerQuietWindows.set(sessionId, window);
    setTimeout(() => {
      if (steerQuietWindows.get(sessionId) === window)
        steerQuietWindows.delete(sessionId);
      promptScheduler.onSteerPoint(sessionId);
    }, INTERRUPT_QUIET_MS);
  }

  function requestFromHarness(
    method: string,
    params: Record<string, unknown>,
    onReply: (frame: unknown) => void,
  ): void {
    const outboundId = nextOutboundId++;
    ownRequests.set(outboundId, onReply);
    if (
      sendToHarness(
        rewriteCwd(
          { jsonrpc: "2.0", id: outboundId, method, params },
          deps.workingDir,
        ),
      )
    )
      return;
    ownRequests.delete(outboundId);
    onReply({ error: { code: -32000, message: "the harness is not running" } });
  }

  function steerIntoTurn(entry: PromptSubmission): Promise<SteerOutcome> {
    const params = (entry.frame as { params?: { prompt?: unknown } }).params;
    return new Promise((resolve) => {
      requestFromHarness(
        STEER_METHOD,
        {
          sessionId: entry.sessionId,
          prompt: params?.prompt ?? [],
          _meta: { steering: { idleBehavior: "promptRequired" } },
        },
        (frame) => {
          const outcome = steerOutcomeOf(frame);
          if (outcome === "injected") generating.add(entry.sessionId);
          resolve(outcome);
        },
      );
    });
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a client's `_session/steering` request is
   * served here and never forwarded to the harness: it becomes a steer-only
   * entry of the Prompt Scheduler, so a channel's steer follows the steer
   * points, batches and order a typed message follows, and joins only the turn
   * its target prompt runs. Its sender is the one the relay stamped, as on a
   * prompt.
   */
  function serveSteer(channel: ClientChannel, id: JsonRpcId, params: unknown) {
    const parsed = steerRequestParamsSchema.safeParse(params);
    if (!parsed.success) {
      sendToChannel(
        channel,
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "invalid _session/steering params" },
        }),
      );
      return;
    }
    const { sessionId, prompt } = parsed.data;
    const { promptId, targetPromptId, channelRules } =
      parsed.data._meta.platform;
    const forwarded =
      channelRules && !deps.mcpServerInstructions
        ? withLeadingText(prompt, channelRules)
        : prompt;
    if (servedSteers.join(sessionId, promptId, { channel, id })) {
      promptScheduler.adoptSteer(sessionId, promptId, channel);
      return;
    }
    if (!promptScheduler.hasWork(sessionId)) {
      logSteerNotTaken(sessionId, promptId, "noRunningTurn", 0);
      servedSteers.settle(sessionId, promptId, "noRunningTurn");
      return;
    }
    if (!runtimeSteers() && !steeringAwaitsInitialize()) {
      deps.log?.(
        `steer ${promptId} for ${sessionId} not taken: the harness cannot steer (manifest ${String(deps.steering ?? "none")}, initialize ${initializeAnswer === null ? "unanswered" : "does not steer"})`,
      );
      servedSteers.drop(sessionId, promptId);
      sendToChannel(
        channel,
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32601,
            message: "This session's harness cannot take a message mid-turn",
          },
        }),
      );
      return;
    }
    engage(channel, sessionId);
    const sender = stampedSenderOf(params, "sender");
    const outboundId = nextOutboundId++;
    const servedAt = performance.now();
    promptScheduler.submit({
      sessionId,
      channel,
      outboundId,
      originalId: null,
      frame: {
        jsonrpc: "2.0",
        id: outboundId,
        method: "session/prompt",
        params: { sessionId, prompt: forwarded },
      },
      promptId,
      typed: prompt,
      blocks: queueableBlocks(prompt),
      steerable: true,
      ...(sender !== null && { sender }),
      steerOnly: {
        targetPromptId,
        answer: (answer) => {
          if (answer !== "injected")
            logSteerNotTaken(
              sessionId,
              promptId,
              answer,
              performance.now() - servedAt,
            );
          servedSteers.settle(sessionId, promptId, answer);
        },
      },
    });
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a channel's steer that does not join its turn
   * becomes that channel's next turn, and only this line says why: the answer
   * the sender got, and how long the steer waited for a steer point first. A
   * steer answered after a long wait waited out the turn.
   */
  function logSteerNotTaken(
    sessionId: string,
    promptId: string,
    answer: SteerOnlyAnswer,
    waitedMs: number,
  ): void {
    deps.log?.(
      `steer ${promptId} for ${sessionId} not taken: ${answer} after ${String(Math.round(waitedMs))} ms`,
    );
  }

  function rewriteRefusal(
    sessionId: string,
  ): { message: string; code: string } | null {
    const entry = deps.sessionMetadata?.get(sessionId);
    const meta = entry?.meta;
    if (
      entry === undefined ||
      deps.sessionMetadata?.isTombstoned(sessionId) === true ||
      (meta?.type !== undefined && meta.type !== SessionType.Regular) ||
      meta?.mode === "terminal" ||
      meta?.threadTs !== undefined ||
      meta?.scheduleId !== undefined ||
      meta?.initialization === true
    )
      return {
        message: "only a chat session can be rewritten",
        code: REWRITE_REFUSED_CODE,
      };
    if (
      controller.isRewriting(sessionId) ||
      promptScheduler.hasWork(sessionId) ||
      pendingRequests.hasFor(sessionId) ||
      bootstrap.has(sessionId)
    )
      return {
        message: "the session is busy; wait until the agent is idle",
        code: REWRITE_BUSY_CODE,
      };
    return null;
  }

  function retireSession(sessionId: string): void {
    deps.sessionMetadata?.tombstone(sessionId);
    transcript.discard(sessionId);
    deps.undeliveredPrompts.forgetSession(sessionId);
    deps.activeTurns.remove(sessionId);
    deps.runResults?.forgetSession(sessionId);
    heldRuns.delete(sessionId);
    supersededEchoes.delete(sessionId);
    servedSteers.forget(sessionId);
  }

  function rewriteFrom(
    channel: ClientChannel,
    id: unknown,
    params: RewriteRequest,
  ): void {
    const fail = (message: string, code?: string): void =>
      sendToChannel(
        channel,
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          error: { code: -32000, message, ...(code && { data: { code } }) },
        }),
      );
    const oldId = params.sessionId;
    const refusal = rewriteRefusal(oldId);
    if (refusal !== null) {
      fail(refusal.message, refusal.code);
      return;
    }
    controller.rewriteStarted(oldId);
    const failRewrite = (message: string, code?: string): void => {
      controller.rewriteEnded(oldId);
      fail(message, code);
    };
    void rewriteCutFor(oldId, params).then(({ cut, history }) => {
      if (cut.kind === "absent") {
        controller.rewriteEnded(oldId);
        sendToChannel(
          channel,
          JSON.stringify({ jsonrpc: "2.0", id, result: { sessionId: oldId } }),
        );
        return;
      }
      if (cut.kind === "missing") {
        failRewrite(
          params.prompt === undefined
            ? "the agent already answered this message"
            : "this message is not in the agent's own history, so the conversation cannot be cut there",
          REWRITE_REFUSED_CODE,
        );
        return;
      }
      if (
        cut.kind === "after" &&
        cut.batch !== undefined &&
        params.mode === "rewind" &&
        deps.sessionCut !== undefined
      ) {
        cutInPlace(
          channel,
          id,
          params,
          { ...cut, batch: cut.batch },
          history,
          deps.sessionCut,
          fail,
        );
        return;
      }
      if (cut.kind === "after" && !sessionForkSupported) {
        failRewrite(
          "this agent cannot rewrite a conversation",
          REWRITE_REFUSED_CODE,
        );
        return;
      }
      forkForRewrite(channel, id, params, cut, history, failRewrite);
    });
  }

  async function rewriteCutFor(
    sessionId: string,
    params: PlatformRewriteFromParams,
  ): Promise<{ cut: RewriteCut; history: string[] | null }> {
    for (let attempt = 1; ; attempt++) {
      const found = await resolveRewriteCut(sessionId, params);
      if (
        found.cut.kind !== "absent" ||
        params.prompt !== undefined ||
        attempt >= TAKE_BACK_HISTORY_ATTEMPTS
      )
        return found;
      await new Promise((r) => setTimeout(r, TAKE_BACK_HISTORY_RETRY_MS));
    }
  }

  async function resolveRewriteCut(
    sessionId: string,
    params: PlatformRewriteFromParams,
  ): Promise<{ cut: RewriteCut; history: string[] | null }> {
    const history =
      (await deps.historyProvider?.fetch(sessionId).catch(() => null)) ?? null;
    const resolved =
      history === null
        ? null
        : params.prompt === undefined
          ? takeBackCutOf(
              history,
              transcript.lines(sessionId).frames,
              params.messageId,
            )
          : rewriteCutOf(
              history,
              transcript.lines(sessionId).frames,
              params.messageId,
            );
    if (resolved !== null) return { cut: resolved, history };
    if (params.upToMessageId === undefined)
      return { cut: { kind: "missing" }, history: null };
    return {
      cut:
        params.upToMessageId === null
          ? { kind: "start" }
          : { kind: "after", entry: params.upToMessageId },
      history: null,
    };
  }

  function forkForRewrite(
    channel: ClientChannel,
    id: unknown,
    params: RewriteRequest,
    cut: Exclude<RewriteCut, { kind: "missing" } | { kind: "absent" }>,
    history: string[] | null,
    fail: (message: string, code?: string) => void,
  ): void {
    const oldId = params.sessionId;
    const fresh = cut.kind === "start";
    const ref = params.mode === "rewind" ? refFor(oldId) : randomUUID();
    requestFromHarness(
      fresh ? "session/new" : "session/fork",
      {
        ...(fresh ? {} : { sessionId: oldId }),
        cwd: ".",
        mcpServers: deps.sessionMcpServers?.(ref) ?? [],
        ...(!fresh && {
          _meta: {
            jetbrains: {
              air: {
                fork: {
                  version: 1,
                  messageId: cut.kind === "after" ? cut.entry : null,
                },
              },
            },
          },
        }),
      },
      (frame) => {
        const newId = extractResultSessionId(frame);
        if (newId === null) {
          fail(
            extractTurnError(frame)?.message ??
              "the harness could not fork the session",
          );
          return;
        }
        harnessOpen.add(newId);
        if (fresh)
          transcript.cacheMetadata(
            newId,
            (frame as { result?: unknown }).result,
          );
        const adjustLines =
          history === null
            ? undefined
            : (lines: string[]) => withOriginalTimes(lines, history);
        bootstrap.fill(
          newId,
          (loaded) => {
            if (!loaded) {
              fail("the rewritten session could not be loaded");
              return;
            }
            controller.rewriteEnded(oldId);
            const meta = {
              ...(deps.sessionMetadata?.get(oldId)?.meta ?? {}),
              ref,
              ...(params.title !== undefined && { customTitle: params.title }),
            };
            if (params.mode === "rewind") {
              deps.sessionMetadata?.adopt(newId, oldId, meta);
              deps.sessionMetadata?.copyAttribution(newId, oldId, {
                starter: true,
              });
              retireSession(oldId);
              tearDownSession(oldId);
            } else {
              deps.sessionMetadata?.set(newId, meta);
              deps.sessionMetadata?.copyAttribution(newId, oldId, {
                starter: false,
              });
            }
            sendToChannel(
              channel,
              JSON.stringify({
                jsonrpc: "2.0",
                id,
                result: { sessionId: newId },
              }),
            );
            if (params.prompt !== undefined && params.promptId !== undefined)
              submitRewrittenPrompt(
                channel,
                newId,
                params.prompt,
                params.promptId,
                params.sender,
              );
          },
          adjustLines,
        );
      },
    );
  }

  function cutInPlace(
    channel: ClientChannel,
    id: unknown,
    params: RewriteRequest,
    cut: { kind: "after"; entry: string; batch: string },
    history: string[] | null,
    sessionCut: SessionCutProvider,
    fail: (message: string, code?: string) => void,
  ): void {
    const sid = params.sessionId;
    const failRewrite = (message: string, code?: string): void => {
      controller.rewriteEnded(sid);
      fail(message, code);
    };
    const viewers = [...engagedViewersOf(sid)];
    const finish = (error?: string): void => {
      resetSession(sid, viewers, (loaded) => {
        endCut(sid);
        if (error !== undefined || !loaded) {
          failRewrite(error ?? "the rewound session could not be loaded");
          return;
        }
        controller.rewriteEnded(sid);
        if (params.title !== undefined) {
          const meta = deps.sessionMetadata?.get(sid)?.meta ?? {};
          deps.sessionMetadata?.set(sid, {
            ...meta,
            customTitle: params.title,
          });
        }
        sendToChannel(
          channel,
          JSON.stringify({ jsonrpc: "2.0", id, result: { sessionId: sid } }),
        );
        if (params.prompt !== undefined && params.promptId !== undefined)
          submitRewrittenPrompt(
            channel,
            sid,
            params.prompt,
            params.promptId,
            params.sender,
          );
      });
    };
    closeInHarness(sid, (closed) => {
      if (!closed) {
        if (sessionForkSupported)
          forkForRewrite(channel, id, params, cut, history, failRewrite);
        else
          failRewrite(
            "this agent cannot rewrite a conversation",
            REWRITE_REFUSED_CODE,
          );
        return;
      }
      cuttingSessions.add(sid);
      void sessionCut
        .cut({
          sessionId: sid,
          before: cut.batch,
          ...(params.prompt === undefined && { dropsTurn: cut.batch }),
        })
        .then((outcome) => {
          if (outcome.ok) {
            finish();
            return;
          }
          if (outcome.refused) {
            endCut(sid);
            failRewrite(outcome.message, REWRITE_REFUSED_CODE);
            return;
          }
          finish(outcome.message);
        });
    });
  }

  function endCut(sessionId: string): void {
    cuttingSessions.delete(sessionId);
    if (
      harnessCold(sessionId) &&
      !rehydratingSessions.has(sessionId) &&
      promptScheduler.hasWork(sessionId)
    )
      startHarnessRehydrate(sessionId);
  }

  function closeInHarness(
    sessionId: string,
    done: (closed: boolean) => void,
  ): void {
    if (harnessCold(sessionId)) {
      done(true);
      return;
    }
    if (!sessionCloseSupported) {
      done(false);
      return;
    }
    requestFromHarness("session/close", { sessionId }, (frame) => {
      const failed = (frame as { error?: unknown }).error !== undefined;
      if (!failed) markHarnessCold(sessionId);
      done(!failed);
    });
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: A Session Reset: after the harness's stored
   * conversation was cut in place, drops the Session's log and what the
   * runtime derived from it, keeping its id, metadata, queue and engaged
   * channels, and fills the log again from history. The viewers engaged
   * before the reset then get one ephemeral platform/sessionReset and load the
   * Session again; their cursors went with the old log, and a viewer's next
   * frame is the next live one. The harness copy stays closed, so the next
   * prompt rehydrates it from the cut store.
   */
  function resetSession(
    sessionId: string,
    viewers: readonly ClientChannel[],
    done: (loaded: boolean) => void,
  ): void {
    markHarnessCold(sessionId);
    appliedSettings.delete(sessionId);
    autonomousTurns.end(sessionId);
    localCommandEchoes.end(sessionId);
    transcript.discard(sessionId);
    openToolCalls.delete(sessionId);
    generating.delete(sessionId);
    supersededEchoes.delete(sessionId);
    runTextBuffers.delete(sessionId);
    chatFormChecks.forget(sessionId);
    bootstrap.fill(sessionId, (loaded) => {
      const line = JSON.stringify(
        buildPlatformSessionResetNotification({ sessionId }),
      );
      for (const viewer of viewers) if (viewer.isOpen()) viewer.send(line);
      done(loaded);
    });
  }

  function submitRewrittenPrompt(
    channel: ClientChannel,
    sessionId: string,
    prompt: PromptBlock[],
    promptId: string,
    sender: Sender | undefined,
  ): void {
    const outboundId = nextOutboundId++;
    const source = {
      jsonrpc: "2.0",
      id: outboundId,
      method: "session/prompt",
      params: {
        sessionId,
        prompt,
        _meta: { platform: { promptId, surface: "ui" } },
      },
    };
    engage(channel, sessionId);
    mapOutbound(outboundId, {
      channel,
      method: "session/prompt",
      promptSessionId: sessionId,
    });
    deps.sessionMetadata?.recordActivity(sessionId);
    const fate = submitPrompt(promptFrameFor(source, sessionId, outboundId), {
      sessionId,
      channel,
      outboundId,
      originalId: null,
      promptId,
      source,
      typed: prompt,
      blocks: queueableBlocks(prompt),
      editable: false,
      steerable: true,
      ...(sender !== undefined && { sender }),
    });
    if (fate === "refused") return;
    if (harnessCold(sessionId) && !rehydratingSessions.has(sessionId))
      startHarnessRehydrate(sessionId);
  }

  function announceQueue(sessionId: string): void {
    const line = JSON.stringify(
      buildPlatformQueueChangedNotification({
        sessionId,
        items: promptScheduler.listing(sessionId),
      }),
    );
    for (const channel of engagedViewersOf(sessionId)) channel.send(line);
  }

  function hasSeeingViewer(sessionId: string): boolean {
    for (const channel of engagedViewersOf(sessionId))
      if (!unseeingChannels.has(channel)) return true;
    return false;
  }

  function appendUserPromptToLog(
    sessionId: string,
    prompt: unknown,
    originator: ClientChannel | null,
    messageId: string,
    meta?: { steered: true },
  ): void {
    if (!Array.isArray(prompt)) return;
    for (const block of prompt) {
      if (!block || typeof block !== "object") continue;
      const update: Record<string, unknown> = {
        sessionUpdate: "user_message_chunk",
        content: block,
        messageId,
        ...(meta !== undefined && { _meta: meta }),
      };
      const line = JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId, update },
      });
      transcript.appendEcho(sessionId, line, originator);
    }
  }

  function broadcastToAll(line: string): void {
    const out = rewriteAuthError(line);
    for (const channel of engagedSessions.keys()) {
      if (channel.isOpen()) channel.send(out);
    }
  }

  function sendToChannel(c: ClientChannel, line: string): void {
    if (c.isOpen()) c.send(line);
  }

  function runtimeBusy(): boolean {
    if (promptScheduler.anyWork() || pendingRequests.any()) return true;
    if (harnessActivity.busySessions().length > 0) return true;
    return deps.backgroundWork.held().length > 0;
  }

  deps.backgroundWork.onChange(() => {
    checkPendingRestart();
    lease.maybeRecycle();
  });

  function detach(channel: ClientChannel): void {
    const sessions = engagedSessions.get(channel);
    engagedSessions.delete(channel);
    nonViewerChannels.delete(channel);
    unseeingChannels.delete(channel);
    transcript.dropChannel(channel);
    bootstrap.dropChannel(channel);
    for (const [outId, m] of outboundIdToClient) {
      if (m.channel === channel && m.promptSessionId === null) {
        outboundIdToClient.delete(outId);
      }
    }
    for (const withdrawn of promptScheduler.withdraw(channel))
      if (withdrawn.promptId !== null)
        servedSteers.drop(withdrawn.sessionId, withdrawn.promptId);

    if (sessions) {
      for (const sid of sessions) {
        promptScheduler.onDetached(sid);
        pendingRequests.reassess(sid);
        maybeCloseIdleSession(sid);
      }
    }
    lease.maybeRecycle();
  }

  function tearDownSession(sessionId: string): void {
    if (sessionCloseSupported && !harnessCold(sessionId)) {
      sendToHarness({
        jsonrpc: "2.0",
        id: nextOutboundId++,
        method: "session/close",
        params: { sessionId },
      });
    }
    harnessColdSessions.delete(sessionId);
    harnessOpen.delete(sessionId);
    appliedSettings.delete(sessionId);
    rehydratingSessions.delete(sessionId);
    const rehydrateTimer = rehydrateTimers.get(sessionId);
    if (rehydrateTimer) clearTimeout(rehydrateTimer);
    rehydrateTimers.delete(sessionId);
    rehydrateLoadIds.delete(sessionId);
    autonomousTurns.end(sessionId);
    localCommandEchoes.end(sessionId);
    openToolCalls.delete(sessionId);
    generating.delete(sessionId);
    supersededEchoes.delete(sessionId);
    dropHarnessWork(sessionId);
    promptScheduler.forget(sessionId);
    runTextBuffers.delete(sessionId);
    chatFormChecks.forget(sessionId);
    pendingRequests.forget(sessionId);
    deps.backgroundWork.forget(sessionId);
    lease.maybeRecycle();
    const reap = idleReapTimers.get(sessionId);
    if (reap) {
      clearTimeout(reap);
      idleReapTimers.delete(sessionId);
    }
    if (deps.unattended?.(sessionId) === true) transcript.release(sessionId);
  }

  function reapIdleSessionNow(sessionId: string): void {
    idleReapTimers.delete(sessionId);
    if (!sessionCloseSupported) return;
    if (hasEngagedChannel(sessionId)) return;
    if (promptScheduler.hasWork(sessionId)) return;
    if (bootstrap.has(sessionId)) return;
    if (pendingRequests.hasFor(sessionId)) return;
    if (harnessActivity.isBusy(sessionId)) return;
    if (deps.backgroundWork.hasWork(sessionId)) {
      idleReapTimers.set(
        sessionId,
        setTimeout(
          () => reapIdleSessionNow(sessionId),
          backgroundWorkRecheckMs,
        ),
      );
      return;
    }

    tearDownSession(sessionId);
    deps.log?.(`closing idle session ${sessionId}`);
  }

  function maybeCloseIdleSession(sessionId: string): void {
    if (idleReapDelayMs <= 0) {
      reapIdleSessionNow(sessionId);
      return;
    }
    const existing = idleReapTimers.get(sessionId);
    if (existing) clearTimeout(existing);
    idleReapTimers.set(
      sessionId,
      setTimeout(() => reapIdleSessionNow(sessionId), idleReapDelayMs),
    );
  }

  function handleAgentLine(line: string): void {
    const frame = parseFrame(line);

    if (frame && isRequest(frame)) {
      pendingRequests.onAgentRequest(
        frame.id,
        extractAgentRequestSessionId(frame),
        line,
      );
      return;
    }

    if (frame && isResponse(frame)) {
      const outboundId = frame.id as number;
      const ownReply = ownRequests.get(outboundId);
      if (ownReply) {
        ownRequests.delete(outboundId);
        ownReply(frame);
        return;
      }
      if (outboundId === initializeInFlight) {
        sessionCloseSupported = hasSessionCapability(frame, "close");
        sessionResumeSupported = hasSessionCapability(frame, "resume");
        sessionForkSupported = hasSessionCapability(frame, "fork");
        harnessSteers = steeringSupported(
          (frame as { result?: unknown }).result,
        );
        if (deps.steering === "native" && !harnessSteers)
          deps.log?.(
            "the manifest says the harness steers natively, but its initialize answer does not advertise steering; mid-turn messages wait for the next turn",
          );
        const { result, error } = frame as {
          result?: unknown;
          error?: unknown;
        };
        for (const w of initializeWaiters ?? [])
          sendToChannel(
            w.channel,
            JSON.stringify({ jsonrpc: "2.0", id: w.id, result, error }),
          );
        initializeWaiters = null;
        if (result !== undefined) initializeAnswer = { result };
        releaseFramesAwaitingInitialize();
      }
      const mapping = outboundIdToClient.get(outboundId);
      if (mapping) {
        outboundIdToClient.delete(outboundId);

        if (settleOrphanedLoad(mapping.attachSessionId, outboundId)) return;

        if (
          mapping.promptSessionId !== null &&
          interruptSteers.consumePromptAnswer(
            mapping.promptSessionId,
            outboundId,
            { channel: mapping.channel, originalId: mapping.originalId },
            frame,
          )
        )
          return;

        const sidFromResult = extractResultSessionId(frame);
        const sidForChannel = sidFromResult ?? mapping.attachSessionId;
        if (sidForChannel) {
          if (mapping.channel) engage(mapping.channel, sidForChannel);
          const cacheable =
            mapping.method === "session/new" ||
            mapping.method === "session/fork" ||
            mapping.method === "session/load" ||
            mapping.method === "session/resume";
          const result = (frame as { result?: unknown }).result;
          if (
            cacheable &&
            result !== undefined &&
            !(mapping.rehydrate && !transcript.metadataOf(sidForChannel).cached)
          ) {
            transcript.cacheMetadata(sidForChannel, result);
          }
          if (cacheable && result !== undefined && !mapping.rehydrate)
            harnessOpen.add(sidForChannel);
          if (
            mapping.method === "session/new" &&
            sidFromResult &&
            deps.sessionMetadata
          ) {
            deps.sessionMetadata.set(sidFromResult, mapping.platformMeta ?? {});
            deps.sessionMetadata.markUnstored(sidFromResult);
            holdFirstPrompt(sidFromResult);
            syncSettings(sidFromResult);
          }
        }

        if (mapping.settingSessionId !== undefined) {
          const error = (
            frame as { error?: { message?: unknown; data?: unknown } }
          ).error;
          if (error !== undefined && mapping.channel === settingsChannel)
            deps.log?.(
              `session setting ${mapping.method} for ${mapping.settingSessionId} refused: ${String(error.message)}`,
            );
          if (error === undefined && mapping.critical === true)
            criticalRetries.delete(
              `${mapping.settingSessionId}:${mapping.method}`,
            );
          const deferred =
            error !== undefined &&
            mapping.critical === true &&
            retryCriticalSetting(
              mapping.settingSessionId,
              mapping,
              outboundId,
              error,
            );
          if (!deferred)
            promptScheduler.onSettingResponse(
              mapping.settingSessionId,
              outboundId,
            );
        }

        if (mapping.attachSessionId) {
          settleUnconfirmedRef(
            mapping.attachSessionId,
            (frame as { error?: unknown }).error === undefined,
          );
          if (
            (mapping.method === "session/load" ||
              mapping.method === "session/resume") &&
            (frame as { error?: unknown }).error === undefined
          )
            deps.sessionMetadata?.markStored(mapping.attachSessionId);
          if (
            !mapping.rehydrate &&
            (mapping.method === "session/load" ||
              mapping.method === "session/resume") &&
            (frame as { error?: unknown }).error === undefined
          ) {
            appliedSettings.delete(mapping.attachSessionId);
            syncSettings(mapping.attachSessionId);
          }
          if (mapping.rehydrate) {
            finishHarnessRehydrate(mapping.attachSessionId, frame);
          } else if (mapping.method === "session/load") {
            bootstrap.onLoadResponse(mapping.attachSessionId, frame);
          }
        }

        if (
          mapping.channel &&
          mapping.channel !== settingsChannel &&
          mapping.originalId !== null
        ) {
          const responseFrame =
            mapping.method === "session/list" && deps.sessionMetadata
              ? injectPlatformMetaIntoList(
                  frame,
                  deps.sessionMetadata,
                  sessionIsRunning,
                  deps.terminalSessionPins?.(),
                )
              : mapping.method === "session/new"
                ? withSessionCapabilities(frame, sessionCapabilities())
                : (frame as object);
          const out = JSON.stringify({
            ...responseFrame,
            id: mapping.originalId,
          });
          if (mapping.channel.isOpen())
            mapping.channel.send(rewriteAuthError(out));
        }

        if (mapping.promptSessionId !== null) {
          const sid = mapping.promptSessionId;
          const lost = harnessLostSession(frame);
          if (lost) {
            deps.log?.(
              `harness lost session ${sid}; the next prompt loads it back`,
            );
            markHarnessCold(sid);
          }
          const { turnEnded, promptId, turnId, runPrompt, steered } =
            promptScheduler.onPromptResponse(sid, outboundId, {
              deferNext: true,
            });
          if (turnEnded) {
            openToolCalls.delete(sid);
            generating.delete(sid);
            localCommandEchoes.end(sid);
            deps.sessionMetadata?.markStored(sid);
          }
          for (const follower of steered)
            answerSteered(follower, extractStopReason(frame));
          if (
            lost &&
            promptScheduler.hasWork(sid) &&
            !rehydratingSessions.has(sid)
          )
            startHarnessRehydrate(sid);
          deps.sessionMetadata?.recordActivity(sid);
          if (hasSeeingViewer(sid)) deps.sessionMetadata?.recordSeen(sid);
          const stopReason = extractStopReason(frame);
          const error = extractTurnError(frame);
          const model = turnModels.get(sid);
          turnModels.delete(sid);
          const chatFormFix =
            turnEnded && turnId !== null
              ? chatFormChecks.end(turnId, {
                  stopReason,
                  failed: lost || error !== undefined,
                  nextPromptWaiting:
                    promptScheduler.hasTurnInFlight(sid) ||
                    promptScheduler.snapshot(sid).length > 0,
                })
              : null;
          transcript.append(
            sid,
            JSON.stringify(
              buildPlatformTurnEndedNotification({
                sessionId: sid,
                ...(promptId !== null && { promptId }),
                ...(turnId !== null && { turnId }),
                ...(stopReason !== null && { stopReason }),
                ...(error !== undefined && { error }),
                ...(model !== undefined && { model }),
                ...(chatFormFix !== null && {
                  chatFormFix: chatFormFix.attempt,
                }),
              }),
            ),
          );
          if (turnEnded) void transcript.settle(sid);
          if (chatFormFix !== null)
            deps.onChatFormFix?.(sid, chatFormFix.prompt);
          if (turnEnded && (runPrompt || isRunSession(sid))) {
            if (harnessActivity.isBusy(sid))
              heldRuns.set(sid, { promptId, stopReason, cancelled: false });
            else finishRun(sid, promptId, stopReason);
          }
          if (turnEnded && (!lost || !promptScheduler.hasWork(sid)))
            deps.onTurnOutcome?.(sid, {
              stopReason,
              error:
                error === undefined
                  ? lost
                    ? "the harness lost the session"
                    : null
                  : [
                      ...(lost ? ["the harness lost the session"] : []),
                      error.message,
                      error.details,
                    ]
                      .filter(Boolean)
                      .join(": "),
            });
          const promptWaitsForReload =
            lost && promptScheduler.listing(sid).length > 0;
          if (
            turnEnded &&
            (lost || error !== undefined) &&
            !promptWaitsForReload &&
            !interruptSteers.clientCancelled(sid)
          )
            markTurnFailed(sid);
          if (turnEnded) promptScheduler.startNext(sid);
          maybeCloseIdleSession(sid);
        }
        lease.maybeRecycle();
      }
      return;
    }

    const sessionId = extractParamsSessionId(frame);
    if (sessionId) {
      const state = deps.harnessState?.read(frame);
      if (state) {
        harnessActivity.report(state.sessionId, state.busy);
        return;
      }
      if (
        orphanedHarnessLoads.has(sessionId) ||
        rehydratingSessions.has(sessionId) ||
        isNoResponseFiller(frame) ||
        localCommandEchoes.isEcho(sessionId, frame)
      ) {
        return;
      }
      if (!bootstrap.has(sessionId)) {
        const activity = deps.onToolActivity && toolActivityIn(frame);
        if (activity) deps.onToolActivity?.(activity);
      }
      const logged = withCutMark(
        line,
        deps.sessionMetadata?.cutToolCallsOf(sessionId) ?? [],
      );
      if (bootstrap.has(sessionId)) {
        transcript.appendReplay(sessionId, logged);
      } else {
        interruptSteers.onSessionUpdate(sessionId, frame);
        const reportedModel = extractReportedModel(frame);
        if (reportedModel !== null) turnModels.set(sessionId, reportedModel);
        const reportedMode = extractReportedMode(frame);
        if (reportedMode !== null) {
          appliedSettings
            .get(sessionId)
            ?.set(
              MODE_SETTING_KEY,
              JSON.stringify({ sessionId, modeId: reportedMode }),
            );
          const entry = deps.sessionMetadata?.get(sessionId);
          const id = deps.modeSettingId;
          if (
            id &&
            entry &&
            !modeReportIsRuntimeWork(sessionId) &&
            entry.meta.settings?.[id] !== reportedMode
          ) {
            deps.sessionMetadata?.set(sessionId, {
              ...entry.meta,
              settings: { ...entry.meta.settings, [id]: reportedMode },
            });
            dropQueuedModeWork(sessionId);
          }
        }
        harnessActivity.noteUpdate(sessionId, toolCallStateOf(frame));
        const text = extractAgentTextChunk(frame);
        if (
          text !== null &&
          (promptScheduler.isRunTurn(sessionId) ||
            heldRuns.has(sessionId) ||
            isRunSession(sessionId))
        )
          accumulateRunText(sessionId, text);
        const update = sessionUpdateKind(frame);
        const promptTurn = promptScheduler.activeTurnId(sessionId);
        if (promptTurn !== null) {
          if (text !== null)
            chatFormChecks.text(promptTurn, text, agentMessageIdOf(frame));
          else if (breaksTextPart(frame)) chatFormChecks.breakText(promptTurn);
        }
        transcript.append(
          sessionId,
          logged,
          promptTurn ?? autonomousTurns.turnFor(sessionId, update),
        );
        if (promptTurn === null) autonomousTurns.afterFrame(sessionId, update);
        else trackSteerPoint(sessionId, frame);
      }
    } else {
      broadcastToAll(line);
    }
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a prompt for a Session that is not Ready
   * waits in the Session Controller and is handled again once the Session is
   * Ready, so it always follows the history it was sent after. A prompt for a
   * Session not in memory, closed and evicted or never opened here, starts its
   * load: it never reaches the harness before the transcript holds the
   * history, so the Replay Log never starts over with only the new turn. A
   * load that fails refuses the prompt.
   */
  const heldPromptIds = new Set<string>();

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a chat resends a prompt it has no confirmation
   * for, after a reload, with the same prompt id. A prompt id this runtime
   * already holds, waiting, running, held for its Session's load, or waiting
   * or started in the Session's log, is answered as a duplicate and never
   * runs twice; one the log says was removed, refused or undelivered is new.
   */
  function promptAlreadyHere(sessionId: string, promptId: string): boolean {
    if (heldPromptIds.has(`${sessionId}:${promptId}`)) return true;
    if (promptScheduler.activeTurnId(sessionId) === promptId) return true;
    if (queueStore.entries(sessionId).some((e) => e.promptId === promptId))
      return true;
    const state = promptStateIn(transcript.lines(sessionId).frames, promptId);
    return state === "waiting" || state === "started";
  }

  function refuseUnredactable(
    channel: ClientChannel,
    frame: JsonRpcFrame,
  ): void {
    const method = (frame as { method?: unknown }).method;
    deps.log?.(
      `dropped a client frame whose text could not be checked for sensitive data: ${typeof method === "string" ? method : "a response"}`,
    );
    if (!isRequest(frame)) return;
    sendToChannel(
      channel,
      JSON.stringify({
        jsonrpc: "2.0",
        id: frame.id,
        error: {
          code: -32000,
          message: REDACTION_FAILED_MESSAGE,
          data: { code: REDACTION_FAILED_CODE },
        },
      }),
    );
  }

  function holdPromptUntilReady(
    channel: ClientChannel,
    id: JsonRpcId,
    sessionId: string,
    data: string,
  ): void {
    engage(channel, sessionId);
    const promptId = platformString(parseFrame(data), "promptId");
    const held = promptId === null ? null : `${sessionId}:${promptId}`;
    if (held !== null) heldPromptIds.add(held);
    controller.whenReady(
      sessionId,
      () => {
        if (held !== null) heldPromptIds.delete(held);
        handleClientMessage(channel, data);
      },
      (message) => {
        if (held !== null) heldPromptIds.delete(held);
        sendToChannel(
          channel,
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            error: { code: -32000, message },
          }),
        );
      },
    );
    if (controller.stateOf(sessionId) !== "unknown") return;
    bootstrap.fill(sessionId, () => {});
  }

  function handleClientMessage(channel: ClientChannel, rawData: string): void {
    const parsed = parseFrame(rawData);
    if (!parsed) {
      deps.log?.(
        `dropping a non-JSON client message of ${String(rawData.length)} characters`,
      );
      return;
    }
    let frame: JsonRpcFrame;
    let data = rawData;
    try {
      frame = redactClientFrame(parsed);
      if (frame !== parsed) data = JSON.stringify(frame);
    } catch {
      refuseUnredactable(channel, parsed);
      return;
    }
    if (!engagedSessions.has(channel)) {
      deps.log?.(
        "dropping a client frame that came after the runtime let its connection go",
      );
      return;
    }

    if (isResponse(frame)) {
      const answered = pendingRequests.answer(withoutAnsweredBy(frame));
      if (answered === null) return;
      recordVerdict(answered, frame);
      lease.maybeRecycle();
      return;
    }

    if (isRequest(frame)) {
      const method =
        typeof (frame as { method?: unknown }).method === "string"
          ? (frame as { method: string }).method
          : "";
      const paramsSid = extractParamsSessionId(frame);

      if (
        (SENDER_WRITES.has(method) || SESSION_SETTING_METHODS.has(method)) &&
        paramsSid &&
        !takesSender(
          deps.sessionMetadata?.get(paramsSid)?.meta,
          stampedSenderOf((frame as { params?: unknown }).params, "sender"),
        )
      ) {
        deps.log?.(
          `refused ${method} into ${paramsSid}: only the owner of a page's conversation writes in it`,
        );
        sendToChannel(
          channel,
          JSON.stringify({
            jsonrpc: "2.0",
            id: frame.id,
            error: PAGE_CONVERSATION_WRITE_REFUSED,
          }),
        );
        return;
      }

      if (method === "platform/updateQueued" && paramsSid) {
        const parsed = platformUpdateQueuedParamsSchema.safeParse(
          (frame as { params?: unknown }).params,
        );
        const updated =
          parsed.success &&
          updateQueuedPrompt(
            paramsSid,
            parsed.data,
            stampedSenderOf((frame as { params?: unknown }).params, "sender"),
          );
        answerQueueEdit(channel, frame.id, updated);
        return;
      }

      if (method === "platform/removeQueued" && paramsSid) {
        const parsed = platformRemoveQueuedParamsSchema.safeParse(
          (frame as { params?: unknown }).params,
        );
        const removed = parsed.success
          ? promptScheduler.remove(paramsSid, parsed.data.promptId)
          : null;
        if (removed !== null) {
          recordQueue(paramsSid, removed.promptId, "removed");
          outboundIdToClient.delete(removed.outboundId);
          if (removed.originalId !== null)
            sendToChannel(
              removed.channel,
              JSON.stringify({
                jsonrpc: "2.0",
                id: removed.originalId,
                result: { stopReason: "cancelled" },
              }),
            );
        }
        answerQueueEdit(channel, frame.id, removed !== null);
        return;
      }

      const sentPromptId =
        method === "session/prompt" ? platformString(frame, "promptId") : null;
      if (
        paramsSid &&
        sentPromptId !== null &&
        promptAlreadyHere(paramsSid, sentPromptId)
      ) {
        deps.log?.(
          `ignored a prompt sent again for ${paramsSid}: ${sentPromptId} is already here`,
        );
        sendToChannel(
          channel,
          JSON.stringify({
            jsonrpc: "2.0",
            id: frame.id,
            result: { _meta: { platform: { duplicate: true } } },
          }),
        );
        return;
      }

      if (
        (method === "session/prompt" || method === STEER_METHOD) &&
        paramsSid &&
        !orphanedHarnessLoads.has(paramsSid)
      ) {
        const effects = controller.meet(paramsSid, "prompt");
        if (effects.includes("refuse")) {
          sendToChannel(
            channel,
            JSON.stringify({
              jsonrpc: "2.0",
              id: frame.id,
              error: { code: -32000, message: "the session was deleted" },
            }),
          );
          return;
        }
        if (effects.includes("holdUntilReady")) {
          holdPromptUntilReady(channel, frame.id, paramsSid, data);
          return;
        }
      }

      if (method === STEER_METHOD) {
        serveSteer(channel, frame.id, (frame as { params?: unknown }).params);
        return;
      }

      if (method === "platform/steerQueued" && paramsSid) {
        const parsed = platformSteerQueuedParamsSchema.safeParse(
          (frame as { params?: unknown }).params,
        );
        const fate = parsed.success
          ? promptScheduler.steerNow(paramsSid, parsed.data.promptId)
          : "not-queued";
        if (fate === "cannot-steer") {
          sendToChannel(
            channel,
            JSON.stringify({
              jsonrpc: "2.0",
              id: frame.id,
              error: {
                code: -32000,
                message:
                  "This agent can't take a message mid-turn; it is sent when the turn ends.",
              },
            }),
          );
          return;
        }
        answerQueueEdit(channel, frame.id, fate === "sent");
        return;
      }

      if (method === "platform/forgetUndelivered" && paramsSid) {
        const id = extractUndeliveredId(frame);
        if (id !== null && deps.undeliveredPrompts.forget(paramsSid, id))
          supersedeEcho(paramsSid, id);
        sendToChannel(
          channel,
          JSON.stringify({ jsonrpc: "2.0", id: frame.id, result: {} }),
        );
        return;
      }

      if (method === "platform/recordUndelivered" && paramsSid) {
        const prompts = extractUndeliveredPrompts(frame);
        if (prompts === null) {
          sendToChannel(
            channel,
            JSON.stringify({
              jsonrpc: "2.0",
              id: frame.id,
              error: {
                code: -32602,
                message: `expected at most ${String(HANDOVER_PROMPT_CAP)} well-formed undelivered prompts; nothing was recorded`,
              },
            }),
          );
          return;
        }
        const disposed = supersededEchoes.get(paramsSid);
        deps.undeliveredPrompts.remember(
          paramsSid,
          disposed === undefined
            ? prompts
            : prompts.filter((p) => !disposed.has(p.id)),
        );
        sendToChannel(
          channel,
          JSON.stringify({ jsonrpc: "2.0", id: frame.id, result: {} }),
        );
        return;
      }

      if (method === "platform/runResult" && paramsSid) {
        const record = deps.runResults?.readFor(paramsSid) ?? null;
        const leftover = deps.activeTurns
          .leftovers()
          .find((marker) => marker.sessionId === paramsSid);
        const response =
          promptScheduler.hasWork(paramsSid) || heldRuns.has(paramsSid)
            ? { status: "pending" }
            : leftover !== undefined
              ? leftover.attempts >= MAX_RESUME_ATTEMPTS
                ? { status: "interrupted" }
                : { status: "pending" }
              : record === null
                ? { status: "none" }
                : { status: "done", result: record };
        sendToChannel(
          channel,
          JSON.stringify({ jsonrpc: "2.0", id: frame.id, result: response }),
        );
        return;
      }

      if (method === "platform/rewriteFrom" && paramsSid) {
        const parsed = platformRewriteFromParamsSchema.safeParse(
          (frame as { params?: unknown }).params,
        );
        const sender = stampedSenderOf(
          (frame as { params?: unknown }).params,
          "sender",
        );
        if (parsed.success)
          rewriteFrom(channel, frame.id, {
            ...parsed.data,
            ...(sender !== null && { sender }),
          });
        else
          sendToChannel(
            channel,
            JSON.stringify({
              jsonrpc: "2.0",
              id: frame.id,
              error: { code: -32602, message: "invalid rewriteFrom params" },
            }),
          );
        return;
      }

      if (method === "platform/reloadHistory" && paramsSid) {
        if (
          promptScheduler.hasWork(paramsSid) ||
          bootstrap.has(paramsSid) ||
          pendingRequests.hasFor(paramsSid) ||
          harnessActivity.isBusy(paramsSid) ||
          deps.backgroundWork.hasWork(paramsSid)
        ) {
          sendToChannel(
            channel,
            JSON.stringify({
              jsonrpc: "2.0",
              id: frame.id,
              error: {
                code: -32000,
                message:
                  "the Session is busy; reload its history once its work ends",
              },
            }),
          );
          return;
        }
        tearDownSession(paramsSid);
        transcript.discard(paramsSid);
        sendToChannel(
          channel,
          JSON.stringify({ jsonrpc: "2.0", id: frame.id, result: {} }),
        );
        return;
      }

      if (method === "platform/deleteSession" && paramsSid) {
        retireSession(paramsSid);
        sendToChannel(
          channel,
          JSON.stringify({ jsonrpc: "2.0", id: frame.id, result: {} }),
        );
        return;
      }

      if (method === "platform/markSeen" && paramsSid) {
        deps.sessionMetadata?.recordSeen(paramsSid);
        sendToChannel(
          channel,
          JSON.stringify({ jsonrpc: "2.0", id: frame.id, result: {} }),
        );
        return;
      }

      if (method === "session/resume" && paramsSid) {
        bootstrap.requestResume(channel, frame.id, paramsSid);
        return;
      }

      if (method === "session/load" && paramsSid) {
        const replayBefore = platformString(frame, "replayBefore");
        const loadToken = platformString(frame, "loadToken") ?? undefined;
        if (platformOf(frame)?.ownEchoes === true)
          transcript.wantOwnEchoes(channel);
        if (replayBefore !== null) {
          bootstrap.requestPage(channel, frame.id, paramsSid, replayBefore, {
            loadToken,
          });
        } else {
          const since = platformLineAddressSchema.safeParse(
            platformOf(frame)?.since,
          );
          bootstrap.requestLoad(channel, frame.id, paramsSid, {
            tail: platformOf(frame)?.tail === true,
            loadToken,
            ...(since.success && { since: since.data }),
          });
        }
        return;
      }

      if (method === "initialize" && initializeAnswer !== null) {
        sendToChannel(
          channel,
          JSON.stringify({ jsonrpc: "2.0", id: frame.id, ...initializeAnswer }),
        );
        return;
      }
      if (method === "initialize" && initializeWaiters !== null) {
        initializeWaiters.push({ channel, id: frame.id });
        return;
      }
      if (method === "initialize") initializeWaiters = [];

      const settingSessionId =
        SESSION_SETTING_METHODS.has(method) && paramsSid ? paramsSid : null;

      if (
        (method === "session/prompt" || settingSessionId !== null) &&
        paramsSid &&
        orphanedHarnessLoads.has(paramsSid)
      ) {
        sendToChannel(
          channel,
          rewriteAuthError(
            JSON.stringify({
              jsonrpc: "2.0",
              id: frame.id,
              error: {
                code: -32000,
                message:
                  "the harness is still loading this session; try again shortly",
              },
            }),
          ),
        );
        return;
      }

      const outboundId = nextOutboundId++;

      if (paramsSid !== null) engage(channel, paramsSid);

      const promptSessionId = method === "session/prompt" ? paramsSid : null;
      if (promptSessionId !== null) deps.onPrompt?.();

      const platformMeta =
        method === "session/new" ? newSessionMeta(frame) : null;
      const promptId =
        method === "session/prompt" ? platformString(frame, "promptId") : null;
      const retryOf =
        method === "session/prompt" ? platformString(frame, "retryOf") : null;
      const strippedFrame =
        platformMeta !== null ||
        method === "session/prompt" ||
        settingSessionId !== null
          ? stripPlatformMeta(frame)
          : frame;
      const forwardFrame =
        platformMeta !== null
          ? withMcpServers(
              strippedFrame,
              deps.sessionMcpServers?.(platformMeta.ref) ?? [],
            )
          : strippedFrame;

      const rewritten =
        promptSessionId !== null
          ? promptFrameFor(frame, promptSessionId, outboundId)
          : rewriteCwd({ ...forwardFrame, id: outboundId }, deps.workingDir);
      mapOutbound(outboundId, {
        channel,
        originalId: frame.id,
        method,
        promptSessionId,
        platformMeta,
        ...(settingSessionId !== null && { settingSessionId }),
      });

      if (promptSessionId !== null) {
        deps.sessionMetadata?.recordActivity(promptSessionId);
        if (hasSeeingViewer(promptSessionId))
          deps.sessionMetadata?.recordSeen(promptSessionId);
        const surface = platformString(frame, "surface");
        const typedPrompt = (frame as { params?: { prompt?: unknown } }).params
          ?.prompt;
        const meta = deps.sessionMetadata?.get(promptSessionId)?.meta;
        const title = meta && !meta.title ? promptTitle(typedPrompt) : null;
        if (title)
          deps.sessionMetadata?.set(promptSessionId, { ...meta, title });

        syncSettings(promptSessionId);
        const sender = stampedSenderOf(
          (frame as { params?: unknown }).params,
          "sender",
        );
        const editable = surface === "ui";
        const steerable = surface === "ui" || surface === MESSAGE_SURFACE;
        const unattended =
          nonViewerChannels.has(channel) &&
          (isMachineSession(promptSessionId) ||
            surface === SCHEDULE_SURFACE ||
            surface === MESSAGE_SURFACE);
        const channelRules = platformString(frame, "channelRules");
        const sentAt = firstSentAt(promptSessionId, retryOf, frame);
        recordQueue(promptSessionId, promptId, "queued", {
          prompt: typedPrompt,
          editable,
          steerable,
          unattended,
          ...(sender !== null && { sender }),
          ...(channelRules !== null && { channelRules }),
          ...(sentAt !== undefined && { sentAt }),
        });
        const fate = submitPrompt(rewritten, {
          sessionId: promptSessionId,
          channel,
          outboundId,
          originalId: frame.id,
          promptId,
          runPrompt: surface === "cli",
          source: frame,
          typed: typedPrompt,
          blocks: queueableBlocks(typedPrompt),
          editable,
          steerable,
          unattended,
          origin: deps.originOf?.(channel),
          boundTo: leaseToken,
          ...(sender !== null && { sender }),
          ...(sentAt !== undefined && { sentAt }),
        });
        if (fate === "refused") {
          recordQueue(promptSessionId, promptId, "removed");
          return;
        }
        if (
          retryOf !== null &&
          deps.undeliveredPrompts.forget(promptSessionId, retryOf)
        )
          supersedeEcho(promptSessionId, retryOf);
        if (
          harnessCold(promptSessionId) &&
          !rehydratingSessions.has(promptSessionId)
        ) {
          startHarnessRehydrate(promptSessionId);
        }
        return;
      }

      if (settingSessionId !== null) {
        const fate = promptScheduler.submitSetting({
          sessionId: settingSessionId,
          channel,
          outboundId,
          originalId: frame.id,
          frame: rewritten,
          promptId: null,
          unattended:
            nonViewerChannels.has(channel) &&
            isMachineSession(settingSessionId),
          modeRole:
            modeRoleOfFrame(
              rewritten,
              deps.modelSettingConfig,
              deps.modeSettingId,
              deps.sessionMetadata?.get(settingSessionId)?.meta.settings?.[
                deps.modeSettingId ?? ""
              ],
              true,
            ) ?? undefined,
        });
        if (
          fate === "queued" &&
          harnessCold(settingSessionId) &&
          !rehydratingSessions.has(settingSessionId)
        )
          startHarnessRehydrate(settingSessionId);
        return;
      }

      sendToHarness(rewritten);
      return;
    }

    const notifSid = extractParamsSessionId(frame);
    if (notifSid) engage(channel, notifSid);
    if (notifSid && (frame as { method?: unknown }).method === "session/cancel")
      interruptSteers.onClientCancel(notifSid);
    const held = notifSid === null ? undefined : heldRuns.get(notifSid);
    if (held && (frame as { method?: unknown }).method === "session/cancel")
      held.cancelled = true;
    sendToHarness(rewriteCwd(frame, deps.workingDir));
  }

  return {
    attach(channel, opts) {
      engagedSessions.set(channel, new Set());
      if (opts?.viewer === false) nonViewerChannels.add(channel);
      if (opts?.marksSeen === false) unseeingChannels.add(channel);
      const buffered: string[] = [];
      let live = false;
      waitingAttaches++;
      const release = (): void => {
        if (live) return;
        live = true;
        waitingAttaches--;
        if (!lease.ensure()) {
          channel.close(1011, "agent process is not running");
          return;
        }
        for (const data of buffered) handleClientMessage(channel, data);
        buffered.length = 0;
      };
      channel.onMessage((data) => {
        if (live) handleClientMessage(channel, data);
        else buffered.push(data);
      });
      let cancelReady: () => void = () => {};
      channel.onClose(() => {
        if (!live) {
          live = true;
          waitingAttaches--;
        }
        cancelReady();
        detach(channel);
      });
      cancelReady = lease.whenReady(release);
    },

    prestart() {
      lease.whenReady(() => lease.ensure());
    },

    status() {
      return {
        idle: !runtimeBusy(),
        backgroundWork: deps.backgroundWork.held(),
      };
    },

    hasSessionWork(sessionId) {
      return promptScheduler.hasWork(sessionId);
    },

    markTurnFailed,

    isSessionRunning(sessionId) {
      return sessionIsRunning(sessionId);
    },

    sessionFrames(sessionId) {
      return transcript.lines(sessionId);
    },

    resetSession(sessionId) {
      tearDownSession(sessionId);
      transcript.forget(sessionId);
      deps.log?.(`reset session ${sessionId}`);
    },

    markSessionCold(sessionId) {
      markHarnessCold(sessionId);
      appliedSettings.delete(sessionId);
    },

    syncSessionSettings(sessionId) {
      syncSettings(sessionId);
    },

    releaseSession(sessionId) {
      releaseQueued(sessionId);
      tearDownSession(sessionId);
      for (const sessions of engagedSessions.values())
        sessions.delete(sessionId);
    },

    engagedChannelsFor,

    resumeQueue,

    holdsSession(sessionId) {
      return (
        hasEngagedChannel(sessionId) ||
        harnessOpen.has(sessionId) ||
        promptScheduler.hasWork(sessionId)
      );
    },

    holdsSessions() {
      for (const sessions of engagedSessions.values())
        if (sessions.size > 0) return true;
      return (
        runtimeBusy() ||
        waitingAttaches > 0 ||
        outboundIdToClient.size > 0 ||
        (sessionCloseSupported && harnessOpen.size > 0)
      );
    },

    refreshEnv(opts) {
      lease.refreshEnv(opts);
    },

    recycleForConfig() {
      lease.recycleForConfig();
    },

    harnesses() {
      const pid = lease.pid();
      if (pid === null) return [];
      return [{ pid, turnSince: promptScheduler.activeTurnSince() }];
    },

    pendingRestart,

    applyPendingRestart() {
      if (pendingRestart() === null) return false;
      return lease.recycleNow();
    },

    onPendingRestartChange(cb) {
      pendingRestartListeners.push(cb);
    },

    shutdown(scope = "process") {
      processExiting = scope === "process";
      lease.shutdown();
    },
  };
}

function extractPlatformMeta(frame: unknown): PlatformSessionMeta | null {
  const parsed = platformSessionMetaSchema.safeParse(platformOf(frame));
  return parsed.success ? parsed.data : null;
}

function newSessionMeta(frame: unknown): PlatformSessionMeta & { ref: string } {
  const { title, ...meta } = extractPlatformMeta(frame) ?? {};
  const shortened = title === undefined ? null : titleOf(title);
  return { ...meta, ...(shortened && { title: shortened }), ref: randomUUID() };
}

function platformString(frame: unknown, key: string): string | null {
  const value = stringAt(platformOf(frame), key);
  return value === "" ? null : value;
}

const TITLE_CHARS = 80;

function promptTitle(prompt: unknown): string | null {
  if (!Array.isArray(prompt)) return null;
  const joined = prompt
    .map((b) =>
      isNonNullObject(b) && b.type === "text" && typeof b.text === "string"
        ? b.text
        : "",
    )
    .join(" ");
  return titleOf(joined);
}

function titleOf(raw: string): string | null {
  const text = separateRendererBlocks(raw).text.replace(/\s+/g, " ").trim();
  if (!text) return null;
  return text.length > TITLE_CHARS
    ? `${text.slice(0, TITLE_CHARS - 1)}…`
    : text;
}

function rehydrateFailureMessage(error: unknown): string {
  if (isNonNullObject(error) && typeof error.message === "string")
    return error.message;
  return "the harness could not load this conversation; the message was not sent";
}

function extractUndeliveredId(frame: unknown): string | null {
  const id = stringAt(paramsOf(frame), "id");
  return id === "" ? null : id;
}

const REDACTION_FAILED_CODE = "REDACTION_FAILED";

const REDACTION_FAILED_MESSAGE =
  "the message could not be checked for sensitive data and was not sent";

const HANDOVER_PROMPT_CAP = 32;

function extractUndeliveredPrompts(
  frame: unknown,
): PlatformUndeliveredPrompt[] | null {
  const parsed = z
    .array(platformUndeliveredPromptSchema)
    .max(HANDOVER_PROMPT_CAP)
    .safeParse(paramsOf(frame)?.prompts);
  return parsed.success ? parsed.data : null;
}

function withMcpServers(frame: object, extra: unknown[]): object {
  if (extra.length === 0 || !isNonNullObject(frame)) return frame;
  const params = frame.params;
  if (!isNonNullObject(params)) return frame;
  const own = Array.isArray(params.mcpServers) ? params.mcpServers : [];
  return { ...frame, params: { ...params, mcpServers: [...own, ...extra] } };
}

function stripPlatformMeta(frame: unknown): object {
  if (!isNonNullObject(frame)) return frame as object;
  const params = frame.params;
  if (!isNonNullObject(params)) return frame as object;
  if (!isNonNullObject(params._meta)) return frame as object;
  return withPlatform(frame, () => null);
}

function toAcpPlatformMeta(session: Session): Record<string, unknown> {
  return {
    mode: session.mode,
    type: session.type,
    createdAt: session.createdAt,
    running: session.running,
    ...(session.scheduleId !== null && { scheduleId: session.scheduleId }),
    ...(session.continuedScheduleIds !== undefined && {
      continuedScheduleIds: session.continuedScheduleIds,
    }),
    ...(session.initialization === true && { initialization: true }),
    ...(session.purpose !== undefined && { purpose: session.purpose }),
    ...(session.threadTs !== null && { threadTs: session.threadTs }),
    ...(session.seenAt !== null && { seenAt: session.seenAt }),
    ...(session.runStartedAt !== null && {
      runStartedAt: session.runStartedAt,
    }),
    ...(session.runTotalMs !== null && { runTotalMs: session.runTotalMs }),
    ...(session.runCount !== null && { runCount: session.runCount }),
    ...(session.harness !== undefined && { harness: session.harness }),
    ...(session.provider !== undefined && { provider: session.provider }),
    ...(session.model !== undefined && { model: session.model }),
    ...(session.customTitle !== undefined && {
      customTitle: session.customTitle,
    }),
    ...(session.autoTitle !== undefined && { autoTitle: session.autoTitle }),
  };
}

export function sessionListAnswer(
  store: SessionMetadataStore,
  isRunning: (sessionId: string) => boolean,
  platformSessionOf: PlatformSessionOf | undefined,
): unknown {
  const answered = injectPlatformMetaIntoList(
    { result: { sessions: [] } },
    store,
    isRunning,
    platformSessionOf,
  ) as { result: unknown };
  return answered.result;
}

function injectPlatformMetaIntoList(
  frame: unknown,
  store: SessionMetadataStore,
  isRunning: (sessionId: string) => boolean,
  platformSessionOf: PlatformSessionOf | undefined,
): object {
  if (!isNonNullObject(frame)) return frame as object;
  const result = frame.result;
  if (!isNonNullObject(result)) return frame as object;

  const listed: ListedHarnessSession[] = [];
  const originals = new Map<string, Record<string, unknown>>();
  for (const raw of Array.isArray(result.sessions) ? result.sessions : []) {
    if (!isNonNullObject(raw) || typeof raw.sessionId !== "string") continue;
    originals.set(platformSessionOf?.(raw.sessionId) ?? raw.sessionId, raw);
    listed.push(raw as unknown as ListedHarnessSession);
  }

  const sessions = composeSessionList(listed, store.all(), {
    isTombstoned: (sessionId) => store.isTombstoned(sessionId),
    isRunning,
    platformSessionOf,
  }).map((session) => {
    const original = originals.get(session.sessionId) ?? {};
    const existingMeta = isNonNullObject(original._meta) ? original._meta : {};
    return {
      ...original,
      sessionId: session.sessionId,
      title: session.title,
      updatedAt: session.updatedAt,
      _meta: { ...existingMeta, platform: toAcpPlatformMeta(session) },
    };
  });

  return { ...frame, result: { ...result, sessions } };
}

function withSessionCapabilities(
  frame: unknown,
  capabilities: SessionCapabilities,
): object {
  const result = resultOf(frame);
  if (result === null || Object.keys(capabilities).length === 0)
    return frame as object;
  const meta = isNonNullObject(result._meta) ? result._meta : {};
  const platform = isNonNullObject(meta.platform) ? meta.platform : {};
  return {
    ...(frame as object),
    result: {
      ...result,
      _meta: { ...meta, platform: { ...platform, ...capabilities } },
    },
  };
}

export function hasSessionCapability(
  frame: unknown,
  name: "close" | "resume" | "fork",
): boolean {
  const caps = resultOf(frame)?.agentCapabilities;
  if (!isNonNullObject(caps)) return false;
  const session = caps.sessionCapabilities;
  return isNonNullObject(session) && isNonNullObject(session[name]);
}

function isAgentOutputChunk(frame: unknown): boolean {
  const kind = sessionUpdateOf(frame)?.sessionUpdate;
  return kind === "agent_message_chunk" || kind === "agent_thought_chunk";
}

function toolCallStateOf(
  frame: unknown,
): { toolCallId: string; started: boolean; settled: boolean } | null {
  const update = sessionUpdateOf(frame);
  if (update === null) return null;
  const { sessionUpdate, toolCallId, status } = update;
  if (sessionUpdate !== "tool_call" && sessionUpdate !== "tool_call_update")
    return null;
  if (typeof toolCallId !== "string") return null;
  const settled = status === "completed" || status === "failed";
  const started = sessionUpdate === "tool_call";
  if (!started && !settled) return null;
  return { toolCallId, started, settled };
}

function steerOutcomeOf(frame: unknown): SteerOutcome {
  const parsed = steerResponseSchema.safeParse(
    (frame as { result?: unknown }).result,
  );
  return parsed.success && parsed.data.outcome === "injected"
    ? "injected"
    : "refused";
}

function queueableBlocks(prompt: unknown): PromptBlock[] {
  if (!Array.isArray(prompt)) return [];
  const blocks = prompt.flatMap((block) => {
    const parsed = promptBlockSchema.safeParse(block);
    return parsed.success ? [parsed.data] : [];
  });
  return capInlineImages(blocks).blocks;
}

function extractStopReason(frame: unknown): string | null {
  const stopReason = stringAt(resultOf(frame), "stopReason");
  return stopReason === "" ? null : stopReason;
}

function extractTurnError(frame: unknown): PlatformTurnEndedParams["error"] {
  if (!isNonNullObject(frame)) return undefined;
  const error = frame.error;
  if (!isNonNullObject(error)) return undefined;
  const message =
    typeof error.message === "string" && error.message.length > 0
      ? capped(error.message)
      : "Internal error";
  const details = jsonRpcErrorDetails(error.data);
  return {
    message,
    ...(details !== undefined && { details: capped(details) }),
  };
}

function capped(text: string): string {
  return text.length > TURN_ERROR_TEXT_CAP
    ? `${text.slice(0, TURN_ERROR_TEXT_CAP)}…`
    : text;
}

const REPORTED_MODEL_META_KEY = "_claude/model";

function extractReportedModel(frame: unknown): string | null {
  const update = sessionUpdateOf(frame);
  const meta = isNonNullObject(update?._meta) ? update._meta : null;
  const model = meta?.[REPORTED_MODEL_META_KEY];
  return typeof model === "string" && model !== "" && model !== "<synthetic>"
    ? model
    : null;
}

const NO_RESPONSE_FILLER = "No response requested.";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The line Claude's SDK makes up, without a model
 * call, when a session it resumes ends on a stopped turn.
 */
function isNoResponseFiller(frame: unknown): boolean {
  const update = sessionUpdateOf(frame);
  if (update === null) return false;
  const content = update.content;
  return (
    update.sessionUpdate === "agent_message_chunk" &&
    isNonNullObject(update._meta) &&
    update._meta[REPORTED_MODEL_META_KEY] === "<synthetic>" &&
    isNonNullObject(content) &&
    content.text === NO_RESPONSE_FILLER
  );
}

const MODE_SETTING_KEY = "session/set_mode:";

/**
 * UNIT_BOUNDARY_DESCRIPTION: what a setting does to the session's mode. A mode
 * someone chose makes that mode the session's, and the harness's report of it
 * confirms the choice: a client's own request, or the mode the owner saved,
 * which the runtime sends for it. The mode the runtime derived, and the model,
 * which the harness reconciles a mode against, make the harness report a mode
 * the setting caused, not one the session took. Every other setting leaves the
 * mode alone.
 */
function modeRoleOfFrame(
  frame: unknown,
  modelSettingConfig: string | undefined,
  modeSettingId: string | undefined,
  chosenMode: string | undefined,
  fromClient: boolean,
): ModeRole | null {
  const setting = frame as
    | { method?: unknown; params?: { configId?: unknown; modeId?: unknown } }
    | null
    | undefined;
  if (setting?.method === "session/set_mode")
    return fromClient || setting.params?.modeId === chosenMode
      ? "owner"
      : "reconcile";
  if (setting?.method !== "session/set_config_option") return null;
  const configId = setting.params?.configId;
  if (modelSettingConfig !== undefined && configId === modelSettingConfig)
    return "reconcile";
  return modeSettingId !== undefined && configId === modeSettingId
    ? fromClient
      ? "owner"
      : "reconcile"
    : null;
}

function settingKeyOf({ method, params }: SessionSettingFrame): string {
  return `${method}:${String(params.configId ?? "")}`;
}

function extractReportedMode(frame: unknown): string | null {
  const update = sessionUpdateOf(frame);
  const mode = update?.currentModeId;
  return update?.sessionUpdate === "current_mode_update" &&
    typeof mode === "string" &&
    mode !== ""
    ? mode
    : null;
}

function sessionUpdateKind(frame: unknown): string | null {
  const kind = sessionUpdateOf(frame)?.sessionUpdate;
  return typeof kind === "string" ? kind : null;
}

function extractAgentTextChunk(frame: unknown): string | null {
  const update = sessionUpdateOf(frame);
  if (update?.sessionUpdate !== "agent_message_chunk") return null;
  const content = update.content;
  if (!isNonNullObject(content) || content.type !== "text") return null;
  return typeof content.text === "string" ? content.text : null;
}

function agentMessageIdOf(frame: unknown): string | undefined {
  const messageId = sessionUpdateOf(frame)?.messageId;
  return typeof messageId === "string" && messageId !== ""
    ? messageId
    : undefined;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: an update the chat shows between two texts of a
 * reply — a tool call, a thought, an image — ends the text part before it, and
 * the chat renders each text part on its own.
 */
function breaksTextPart(frame: unknown): boolean {
  const update = sessionUpdateOf(frame);
  const content = isNonNullObject(update?.content) ? update.content : null;
  switch (update?.sessionUpdate) {
    case "tool_call":
      return true;
    case "agent_thought_chunk":
      return (
        content?.type === "image" ||
        (content?.type === "text" &&
          typeof content.text === "string" &&
          content.text !== "")
      );
    case "agent_message_chunk":
      return content?.type === "image";
    default:
      return false;
  }
}

function extractParamsSessionId(frame: unknown): string | null {
  return stringAt(paramsOf(frame), "sessionId");
}

function extractAgentRequestSessionId(frame: unknown): string | null {
  const sid = extractParamsSessionId(frame);
  return sid === "" ? null : sid;
}

function extractResultSessionId(frame: unknown): string | null {
  return stringAt(resultOf(frame), "sessionId");
}
