import { join } from "node:path";
import { parseQualifiedModel, type SessionSteering } from "api-server-api";
import type { DocumentStoreBackend } from "../../core/document-store.js";
import type { ToolActivity } from "../changes/index.js";
import { leaseSpawnEnv, type LeaseEnvReader } from "../../core/runtime-env.js";
import {
  isPlatformSubagentSetting,
  modelConstraintsFor,
  platformSubagentSettingsError,
  sessionSettingsError,
  type SessionRepository,
  type SessionsService,
  withoutApproval,
} from "agent-runtime-api";
import { createChildAgentProcess } from "./infrastructure/create-child-agent-process.js";
import { nonClaudeModelEnv } from "./domain/non-claude-env.js";
import {
  createWorkerHistoryProvider,
  type HistoryProvider,
} from "./infrastructure/history-provider.js";
import {
  createWorkerSessionCutProvider,
  type SessionCutProvider,
} from "./infrastructure/session-cut-provider.js";
import { createRunResultStore } from "./infrastructure/run-result-store.js";
import { createServedSteers } from "./services/acp-runtime/served-steers.js";
import {
  createPlatformMcpEntryStore,
  type PlatformMcpEntryStore,
} from "./infrastructure/platform-mcp-entry-store.js";
import { createSessionTokenCache } from "./infrastructure/session-tokens.js";
import {
  createUndeliveredPromptStore,
  type UndeliveredPromptStore,
} from "./infrastructure/undelivered-prompt-store.js";
import {
  createActiveTurnStore,
  type ActiveTurnStore,
} from "./infrastructure/active-turn-store.js";
import { createSessionDefaultsStore } from "./infrastructure/session-defaults-store.js";
import {
  createSessionMetadataStore,
  type SessionMetadataStore,
} from "./infrastructure/session-metadata-store.js";
import {
  createAcpRuntime,
  DEFAULT_LOG_BYTES_CAP,
  DEFAULT_REPLAY_TAIL_EVENTS,
  hasSessionCapability,
  sessionListAnswer,
  type ReportableTurn,
} from "./services/acp-runtime/acp-runtime.js";
import { createSessionTranscript } from "./services/acp-runtime/session-transcript.js";
import { createSessionController } from "./services/session-controller.js";
import { createPromptQueueStore } from "./services/prompt-queue-store.js";
import {
  modeSettingOf,
  sessionSettingFrames,
  type SessionHarness,
} from "./services/session-setting-frames.js";
import type { AgentRequestObserver } from "./services/acp-runtime/pending-agent-requests.js";
import { createChatFormFixer } from "./services/chat-form-fixer.js";
import {
  createOnceReporter,
  findOriginSession,
} from "./services/once-reporter.js";
import {
  createBackgroundWorkRegistry,
  type BackgroundWorkRegistry,
} from "./services/background-work-registry.js";
import {
  createHarnessWork,
  type HarnessWork,
} from "./services/harness-work.js";
import type { KeepPolicy } from "../processes/index.js";
import type { ModelCatalog } from "../model-catalog/index.js";
import { automaticModelOf, modelUsableOn } from "./domain/catalog-model.js";
import {
  createTriggerSessionDriver,
  type TriggerSessionDriver,
} from "./services/trigger-session-driver.js";
import {
  createSessionChanges,
  notifyingSessionMetadataStore,
  type SessionChanges,
} from "./services/session-changes.js";
import { createSessionsService } from "./services/sessions-service.js";
import {
  claudeSessionState,
  type HarnessStatePort,
} from "./domain/harness-state.js";
import {
  readTerminalSessionPins,
  type PlatformSessionOf,
} from "./infrastructure/terminal-session-pins.js";
import { settleTerminalSessions } from "./infrastructure/terminal-session-settlement.js";
import {
  createLeaseRouter,
  type LeaseRouter,
} from "./services/lease-router.js";
import { withReplayLog } from "./services/acp-runtime/replay-history.js";
import {
  createReplayLogStore,
  type ReplayLogs,
} from "./infrastructure/replay-log-store.js";

export interface ComposeAcpOptions {
  command: string[];
  workingDir: string;
  agentHome: string;
  stateBackend: DocumentStoreBackend;
  envReader: LeaseEnvReader;
  defaultHarness: string;
  harnesses: Readonly<Record<string, HarnessRuntime>>;
  keepPolicy: KeepPolicy;
  onToolActivity?: (activity: ToolActivity) => void;
  commandEnv?: Record<string, string>;
  onTurnOutcome?: (
    sessionId: string,
    end: { stopReason: string | null; error: string | null },
  ) => void;
  agentRequests: AgentRequestObserver;
  permissionWaitMs?: () => number | undefined;
  sessionRepositories?: (sessionId: string) => SessionRepository[];
  onPrompt: () => void;
  beforeFirstPrompt?: (sessionId: string) => Promise<unknown>;
  providerAliases: () => string[];
  catalog: ModelCatalog;
  aliasOfConnection: (connectionId: string) => string | null;
  unroutedProviderEnv?: (harness: string) => Record<string, string>;
  routerEnv?: (harness: string) => Record<string, string>;
  nativeConnectionOf?: (harness: string, model: string | null) => string | null;
  modelRequired: (harness: string) => boolean;
  nativeEnv?: (connectionId: string) => Record<string, string>;
  leaseIdleMs?: number;
  beforeSpawn?: () => Promise<void>;
  spawnWorkTimeoutMs?: number;
  /* UNIT_BOUNDARY_DESCRIPTION: asks the api-server for the Session token of one Session reference, over the Agent's own harness route; with none, a Connection's MCP entry carries no token and its calls act for nobody. */
  issueSessionToken?: (ref: string) => Promise<string>;
  log: (msg: string) => void;
}

export type HarnessStateDialect = "claude-code";

const HARNESS_STATE_PORTS: Record<HarnessStateDialect, HarnessStatePort> = {
  "claude-code": claudeSessionState,
};

export interface HarnessRuntime extends SessionHarness {
  sessionHistory?: {
    module: string;
    exportName?: string;
  };
  sessionCut?: {
    module: string;
    exportName?: string;
  };
  terminalSessionPins?: string;
  terminalSessionsUnlinked?: boolean;
  terminalSessionLogs?: string;
  sessionModel: boolean;
  initialize?: Record<string, unknown>;
  harnessState?: HarnessStateDialect;
  steering?: SessionSteering;
  loadTimeoutMs?: number;
  nonClaudeModelEnv?: Record<string, string>;
}

const isModelSetting = (
  harness: HarnessRuntime | undefined,
  id: string,
): boolean =>
  harness?.catalog?.options.some(
    (o) => o.id === id && o.category === "model",
  ) === true;

const canonicalSetting = (value: string): string => {
  const parsed = parseQualifiedModel(value, { claudePrefix: true });
  return parsed ? `${parsed.alias}/${parsed.upstreamId}` : value;
};

const UNATTENDED_TYPES = new Set([
  "channel_slack",
  "channel_telegram",
  "artifact",
  "schedule_cron",
  "schedule_once",
]);

/**
 * UNIT_BOUNDARY_DESCRIPTION: the manifest's own value for each setting a
 * session or process takes from the platform, so a setting nobody chose runs
 * on the harness's documented default and never on whatever its settings
 * file was left with. A setting for the harness's own subagents keeps
 * following the session, and one with no declared default stays the
 * harness's, and so does one the session's model does not take (Haiku takes
 * no effort). So does the permission mode, and any setting whose default a
 * person must approve: such a default asks for approvals, which would stall
 * every unattended turn and undo the mode the agent's image sets for its
 * provider.
 */
function manifestDefaults(
  harness: HarnessRuntime | undefined,
  scope: "session" | "process",
  model?: string | null,
): Record<string, string> {
  const allowed =
    model === undefined
      ? undefined
      : modelConstraintsFor(harness?.catalog, model);
  return Object.fromEntries(
    (harness?.catalog?.options ?? []).flatMap((option) => {
      const binding = harness?.sessionSettings?.[option.id];
      if (
        !binding ||
        option.subagents ||
        option.category === "mode" ||
        option.default === undefined ||
        option.choices.some(
          (c) => c.value === option.default && c.needsApproval,
        ) ||
        allowed?.[option.id]?.includes(option.default) === false
      )
        return [];
      const process = "env" in binding;
      const session = "mode" in binding || "configOption" in binding;
      return (scope === "process" ? process : session)
        ? [[option.id, option.default] as const]
        : [];
    }),
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: a native process names a model the way the
 * harness does, without the Connection's alias, as the model frame does.
 */
function processEnvOf(
  harness: HarnessRuntime | undefined,
  settings: Record<string, string> | undefined,
  native: boolean,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [id, value] of Object.entries(settings ?? {})) {
    const binding = harness?.sessionSettings?.[id];
    if (!binding || !("env" in binding)) continue;
    const rendered =
      native && isModelSetting(harness, id)
        ? (parseQualifiedModel(value, { claudePrefix: true })?.upstreamId ??
          value)
        : value;
    for (const name of binding.env) env[name] = rendered;
  }
  return env;
}

function historyProviderOf(
  opts: ComposeAcpOptions,
  declared: HarnessRuntime["sessionHistory"],
): HistoryProvider | undefined {
  if (declared === undefined) return undefined;
  return createWorkerHistoryProvider({
    modulePath: declared.module,
    exportName: declared.exportName,
    log: opts.log,
  });
}

const HISTORY_READ_PAGE_BYTES = 2 * 1024 * 1024;
const IDLE_SWEEP_MS = 10 * 60 * 1000;

export function composeAcp(opts: ComposeAcpOptions): {
  runtime: LeaseRouter;
  replayLogs: ReplayLogs;
  triggerDriver: TriggerSessionDriver;
  sessionMetadata: SessionMetadataStore;
  backgroundWork: BackgroundWorkRegistry;
  harnessWork: HarnessWork;
  sessions: SessionsService;
  sessionChanges: SessionChanges;
  activeTurns: ActiveTurnStore;
  undeliveredPrompts: UndeliveredPromptStore;
  platformMcpEntry: PlatformMcpEntryStore;
  warmHistory: () => void;
} {
  const sessionChanges = createSessionChanges();
  const platformMcpEntry = createPlatformMcpEntryStore(opts.stateBackend);
  const sessionTokens = opts.issueSessionToken
    ? createSessionTokenCache({ issue: opts.issueSessionToken, log: opts.log })
    : null;
  let reportTurn: (report: ReportableTurn) => void = () => {};
  let fixChatForm: (sessionId: string, prompt: string) => void = () => {};
  const sessionMetadata = notifyingSessionMetadataStore(
    createSessionMetadataStore(opts.stateBackend),
    sessionChanges,
  );
  settleTerminalSessions({
    store: sessionMetadata,
    pinsDirOf: (harness) => opts.harnesses[harness]?.terminalSessionPins,
    logsDirOf: (harness) => opts.harnesses[harness]?.terminalSessionLogs,
    unlinked: (harness) =>
      opts.harnesses[harness]?.terminalSessionsUnlinked === true,
    log: opts.log,
  });
  const backgroundWork = createBackgroundWorkRegistry({
    keepPolicy: opts.keepPolicy,
    log: opts.log,
  });
  const undeliveredPrompts = createUndeliveredPromptStore(
    opts.stateBackend,
    () => new Date().toISOString(),
  );
  const activeTurns = createActiveTurnStore(opts.stateBackend);
  const historyProviders = new Map(
    Object.entries(opts.harnesses).map(([name, h]) => [
      name,
      historyProviderOf(opts, h.sessionHistory),
    ]),
  );
  const sessionCuts = new Map(
    Object.entries(opts.harnesses).flatMap(
      ([name, h]): [string, SessionCutProvider][] =>
        h.sessionCut
          ? [
              [
                name,
                createWorkerSessionCutProvider({
                  modulePath: h.sessionCut.module,
                  exportName: h.sessionCut.exportName,
                  log: opts.log,
                }),
              ],
            ]
          : [],
    ),
  );
  const pinDirs = Object.values(opts.harnesses).flatMap((h) =>
    h.terminalSessionPins ? [h.terminalSessionPins] : [],
  );
  const terminalSessionPinsOf = (dirs: string[]) => (): PlatformSessionOf => {
    const maps = dirs.map(readTerminalSessionPins);
    return (harnessSessionId) =>
      maps.map((of) => of(harnessSessionId)).find((id) => id !== undefined);
  };
  const terminalSessionPins =
    pinDirs.length > 0 ? terminalSessionPinsOf(pinDirs) : undefined;
  const harnessOfSession = (sessionId: string): string =>
    sessionMetadata.get(sessionId)?.meta.harness ?? opts.defaultHarness;
  const historyProvider: HistoryProvider | undefined = [
    ...historyProviders.values(),
  ].some((p) => p !== undefined)
    ? {
        fetch: (sessionId) =>
          historyProviders.get(harnessOfSession(sessionId))?.fetch(sessionId) ??
          Promise.resolve(null),
        missingAfter: (sessionId, after, missingOpts) =>
          historyProviders
            .get(harnessOfSession(sessionId))
            ?.missingAfter?.(sessionId, after, missingOpts) ??
          Promise.resolve(null),
      }
    : undefined;
  const runResults = createRunResultStore(opts.stateBackend);
  const replayLogs = createReplayLogStore({
    dir: join(opts.agentHome, ".platform", "replay"),
    log: opts.log,
  });
  /* UNIT_BOUNDARY_DESCRIPTION: the agent's one Session Transcript, beside its one Replay Log store: every lease runtime writes and serves each Session through it, so a Session has one log and one file writer whichever lease runs it, and it keeps in memory every Session that a lease shows, holds open or has work for. */
  const transcript = createSessionTranscript({
    logBytesCap: DEFAULT_LOG_BYTES_CAP,
    replayTailEvents: DEFAULT_REPLAY_TAIL_EVENTS,
    engagedChannelsFor: (sessionId) => runtime.engagedChannelsFor(sessionId),
    pinned: (sessionId) => runtime.holdsSession(sessionId),
    files: replayLogs,
    onChange: (sessionId, holds) =>
      controller.transcriptChanged(sessionId, holds),
    log: opts.log,
  });
  const queues = createPromptQueueStore();
  const controller = createSessionController({
    holds: (sessionId) => transcript.metadataOf(sessionId).cached,
    deleted: (sessionId) => sessionMetadata.isTombstoned(sessionId),
    log: opts.log,
  });
  setInterval(() => transcript.evictIdle(), IDLE_SWEEP_MS).unref();
  const servedSteers = createServedSteers();
  const runtime = createLeaseRouter({
    queues,
    servedSteers,
    sessionDefaults: createSessionDefaultsStore(opts.stateBackend),
    defaultHarness: opts.defaultHarness,
    harnessKnown: (harness) => Object.hasOwn(opts.harnesses, harness),
    providerAliases: opts.providerAliases,
    aliasOfConnection: opts.aliasOfConnection,
    ...(opts.nativeConnectionOf && {
      nativeConnectionOf: opts.nativeConnectionOf,
    }),
    modelEnvOf: (harness, model, settings) => {
      const runtime = opts.harnesses[harness];
      return nonClaudeModelEnv(runtime?.nonClaudeModelEnv, [
        model,
        ...Object.entries(settings ?? {}).flatMap(([id, value]) =>
          isModelSetting(runtime, id) ? [value] : [],
        ),
      ]);
    },
    modelRequired: opts.modelRequired,
    modelUsable: (harness, model) =>
      modelUsableOn(opts.catalog, harness, model, opts.providerAliases()),
    listingFailure: (model, harness) =>
      opts.catalog.listingFailureOf(harness, model),
    retrySoon: () => opts.catalog.retrySoon(),
    automaticModel: (harness, preferAliases) =>
      automaticModelOf(
        opts.catalog,
        harness,
        preferAliases,
        opts.providerAliases(),
      ),
    onCatalogChange: (listener) => opts.catalog.onChange(listener),
    envReady: () => opts.envReader.ready(),
    initializeFor: (harness) => opts.harnesses[harness]?.initialize ?? null,
    listSessions: (isRunning) =>
      sessionListAnswer(sessionMetadata, isRunning, terminalSessionPins?.()),
    agentRequests: opts.agentRequests,
    ...(opts.leaseIdleMs !== undefined && { leaseIdleMs: opts.leaseIdleMs }),
    settingScope: (harness, id) => {
      const binding = opts.harnesses[harness]?.sessionSettings?.[id];
      return binding === undefined
        ? null
        : "env" in binding
          ? "process"
          : "session";
    },
    settingsError: (harness, settings, model) => {
      const runtime = opts.harnesses[harness];
      const unbound = Object.keys(settings).find(
        (id) =>
          !isPlatformSubagentSetting(id) &&
          runtime?.sessionSettings?.[id] === undefined,
      );
      if (unbound)
        return `The ${harness} harness cannot set ${unbound} for one session`;
      const platform = platformSubagentSettingsError(
        settings,
        (h) => opts.harnesses[h]?.catalog,
      );
      if (platform) return platform;
      const native = (m: string | null) =>
        (opts.nativeConnectionOf?.(harness, m) ?? null) !== null;
      const crossed = Object.entries(settings).find(
        ([id, value]) =>
          isModelSetting(runtime, id) &&
          native(canonicalSetting(value)) !== native(model),
      );
      if (crossed)
        return `The ${crossed[0]} setting ${crossed[1]} cannot run beside this session's model: one harness process reaches either the Model Router or a provider it runs natively, not both`;
      return sessionSettingsError(runtime?.catalog, settings, model);
    },
    sessionMetadata,
    backgroundWork,
    keepPolicy: opts.keepPolicy,
    log: opts.log,
    createRuntime: (pair, scoped) => {
      const harness = opts.harnesses[pair.harness];
      const ownHistory = historyProviders.get(pair.harness);
      const ownCut = sessionCuts.get(pair.harness);
      const ownPins = harness?.terminalSessionPins;
      const settingInput = (sessionId: string) => {
        const model = runtime.sessionChoice(sessionId).model;
        const meta = sessionMetadata.get(sessionId)?.meta;
        const unattended = UNATTENDED_TYPES.has(meta?.type ?? "");
        return {
          sessionId,
          harness,
          model,
          native: pair.native !== undefined,
          agentApproval: runtime.defaults()?.toolApproval ?? null,
          unattended,
          settings: {
            ...manifestDefaults(harness, "session", model),
            /* UNIT_BOUNDARY_DESCRIPTION: a channel or schedule session keeps no tool approval of its own, so it runs on the agent's, or on the default one; only a chat session picks its own. */
            ...(unattended
              ? withoutApproval(harness?.catalog, meta?.settings)
              : meta?.settings),
          },
        };
      };
      return createAcpRuntime({
        undeliveredPrompts,
        activeTurns,
        runResults,
        replayLogs,
        transcript,
        controller,
        queues,
        owns: scoped.owns,
        originOf: scoped.originOf,
        channelFor: scoped.channelFor,
        unattended: (sessionId) => {
          const meta = sessionMetadata.get(sessionId)?.meta;
          return (
            UNATTENDED_TYPES.has(meta?.type ?? "") || Boolean(meta?.scheduleId)
          );
        },
        servedSteers,
        ...(opts.beforeSpawn && { beforeSpawn: opts.beforeSpawn }),
        ...(opts.spawnWorkTimeoutMs !== undefined && {
          spawnWorkTimeoutMs: opts.spawnWorkTimeoutMs,
        }),
        sessionMcpServers: (ref) =>
          platformMcpEntry.sessionServers(
            ref,
            sessionTokens?.tokenOf(ref) ?? null,
          ),
        ...(sessionTokens && {
          sessionMcpServersPending: (ref: string) => sessionTokens.pending(ref),
        }),
        onReportableTurnEnded: (report) => reportTurn(report),
        onChatFormFix: (sessionId, prompt) => fixChatForm(sessionId, prompt),
        spawnAgent: () => {
          scoped.harnessSpawned();
          return createChildAgentProcess({
            command: opts.command,
            workingDir: opts.workingDir,
            env: {
              ...leaseSpawnEnv(opts.envReader, {
                harness: pair.harness,
                provider: null,
                model: null,
              }),
              ...(pair.native
                ? opts.nativeEnv?.(pair.native)
                : {
                    ...opts.unroutedProviderEnv?.(pair.harness),
                    ...opts.routerEnv?.(pair.harness),
                    ...pair.env,
                  }),
              ...processEnvOf(
                harness,
                {
                  ...manifestDefaults(harness, "process"),
                  ...scoped.pair().settings,
                },
                scoped.pair().native !== undefined,
              ),
              ...opts.commandEnv,
            },
          });
        },
        backgroundWork: scoped.backgroundWork,
        onHarnessExited: scoped.onHarnessExited,
        ...(opts.onTurnOutcome && { onTurnOutcome: opts.onTurnOutcome }),
        sessionSettingFrames: (sessionId) =>
          sessionSettingFrames(settingInput(sessionId)),
        modelSettingConfig: harness?.sessionModelFrame?.configOption,
        modeSettingId: modeSettingOf(harness)?.id,
        workingDir: opts.workingDir,
        sessionMetadata,
        ...(harness?.harnessState && {
          harnessState: HARNESS_STATE_PORTS[harness.harnessState],
        }),
        ...(harness?.steering && { steering: harness.steering }),
        ...(harness?.loadTimeoutMs && {
          harnessLoadTimeoutMs: harness.loadTimeoutMs,
        }),
        ...(opts.onToolActivity && { onToolActivity: opts.onToolActivity }),
        agentRequests: scoped.agentRequests,
        ...(opts.permissionWaitMs && {
          permissionTtlMs: opts.permissionWaitMs,
        }),
        onPrompt: opts.onPrompt,
        ...(opts.beforeFirstPrompt && {
          beforeFirstPrompt: opts.beforeFirstPrompt,
        }),
        ...(ownHistory ? { historyProvider: ownHistory } : {}),
        ...(ownCut ? { sessionCut: ownCut } : {}),
        ...(harness?.initialize && {
          harnessForks: hasSessionCapability(
            { result: harness.initialize },
            "fork",
          ),
        }),
        ...(ownPins
          ? { terminalSessionPins: terminalSessionPinsOf([ownPins]) }
          : {}),
        log: (msg) => opts.log(`[${pair.harness}] ${msg}`),
        envReadyAtBoot: opts.envReader.ready(),
        idleReapDelayMs: 3_000,
      });
    },
  });
  const triggerDriver = createTriggerSessionDriver({
    acpRuntime: runtime,
    modelMissing: (sessionId) => runtime.modelMissing(sessionId),
    modelReady: (sessionId) => runtime.modelReady(sessionId),
    log: opts.log,
  });
  fixChatForm = createChatFormFixer({
    driver: triggerDriver,
    log: (msg) => opts.log?.(msg),
  });
  reportTurn = createOnceReporter({
    driver: triggerDriver,
    findOriginSession: (origin) => findOriginSession(sessionMetadata, origin),
    log: (msg) => opts.log?.(msg),
  });
  const sessions = createSessionsService({
    sessionMetadata,
    isRunning: (sessionId) => runtime.isSessionRunning(sessionId),
    changes: sessionChanges,
    sessionFrames: (sessionId) => runtime.sessionFrames(sessionId),
    ...(opts.sessionRepositories && {
      sessionRepositories: opts.sessionRepositories,
    }),
    historyProvider: withReplayLog({
      files: replayLogs,
      ...(historyProvider && { inner: historyProvider }),
      pageBytes: HISTORY_READ_PAGE_BYTES,
      wholeReads: "all",
      unstored: (sessionId) =>
        sessionMetadata.get(sessionId)?.unstored === true,
      onSource: () => {},
      log: opts.log,
    }),
    ...(terminalSessionPins ? { terminalSessionPins } : {}),
  });

  return {
    runtime,
    replayLogs,
    triggerDriver,
    sessionMetadata,
    backgroundWork,
    harnessWork: createHarnessWork({
      registry: backgroundWork,
      router: runtime,
    }),
    sessions,
    sessionChanges,
    activeTurns,
    undeliveredPrompts,
    platformMcpEntry,
    warmHistory: () => {
      for (const provider of historyProviders.values()) provider?.warm?.();
    },
  };
}
