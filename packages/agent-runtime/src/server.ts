import http from "node:http";
import { existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { WebSocketServer } from "ws";
import { createHTTPHandler } from "@trpc/server/adapters/standalone";
import { applyWSSHandler } from "@trpc/server/adapters/ws";
import { appRouter } from "agent-runtime-api/router";
import {
  AGENT_HOME_DIR,
  AGENT_WORK_DIR,
  STAGED_SKILLS_DIR,
  FILE_UPLOAD_ROUTE,
  backgroundWorkReportSchema,
  keepMarkRequestSchema,
  type AgentRuntimeContext,
  type ApplyStateInput,
} from "agent-runtime-api";
import { z } from "zod";
import { createFileDocumentStoreBackend } from "./core/document-store.js";
import { startMemReaper, startRuntimeMetrics } from "./core/mem-reaper.js";
import { expandHome } from "./core/expand-home.js";
import { createFilesService } from "./modules/files.js";
import { composeArtifactApi } from "./modules/artifact-api/compose.js";
import { composeKbPublish } from "./modules/kb-publish/compose.js";
import { createFileUploadHandler } from "./modules/file-upload.js";
import { createImportHandlers, sweepStaging } from "./modules/import/index.js";
import { composeSkills, resolveGitHubToken } from "./modules/skills/index.js";
import { createGitCredentialHelperSetup } from "./modules/git/credential-helper.js";
import { createPodServiceSupervisor } from "./modules/pod-service.js";
import {
  createModelCatalog,
  modelCatalogCachePath,
  servesHarness,
  VENDORED_PRICE_TABLE,
  watchHarnessCatalog,
} from "./modules/model-catalog/index.js";
import {
  composeModelRouter,
  routerEnvFor,
  BEDROCK_TEMPLATE,
  bedrockRouterEnv,
  createCallerSessionLookup,
  createModelCallExporter,
  homeConnectionEnv,
} from "./modules/model-router/index.js";
import { composeBrowser } from "./modules/browser-preview.js";
import { config } from "./modules/config.js";
import { composeAcp } from "./modules/acp/compose.js";
import { prepareProcesses } from "./modules/processes/index.js";
import { createEnvironmentForward } from "./modules/environment-forward.js";
import {
  composeChanges,
  createGitTraceReader,
  gitTraceEnv,
  PULL_REQUEST_TTL_MS,
  sessionEnvVarsOf,
} from "./modules/changes/index.js";
import { recoverInterruptedTurns } from "./modules/acp/services/interrupted-turn-recovery.js";
import {
  createTerminalSessionLookup,
  sessionDirectoryEntries,
} from "./modules/acp/index.js";
import { createWebSocketChannel } from "./modules/acp/infrastructure/create-websocket-channel.js";
import {
  composeRuntimeChannel,
  createArtifactTouchReporter,
  createToolApprovalReporter,
  createEnvPlugin,
  createInvocationScriptPlugin,
  createEnvStateStore,
  staleEnvReason,
  createModelDiscovery,
  createFilePlugin,
  createHarnessClient,
  createInvocationWatch,
  createScheduleRunReport,
  createSubAgentsRunning,
  createMcpEntryPlugin,
  createSkillInstallPlugin,
  loadManifest,
  pluginStateRoot,
  readSkillInstallBootState,
  resolveDrivers,
  harnessConfigBindingOf,
  readCurrentValues,
  sessionModelOf,
  type RuntimeManifest,
} from "./modules/runtime-channel/index.js";
import { harnessManifestPaths } from "./modules/runtime-channel/manifest-paths.js";
import { mergedSpawnEnv } from "./core/runtime-env.js";
import { reportHomeVolumeFullOnCrash } from "./core/home-volume-full.js";
import { type SessionChoice } from "./modules/acp/services/lease-router.js";
import {
  aliasForTemplateId,
  HARNESS_HOME_PROVIDERS,
  parseQualifiedModel,
} from "api-server-api";
import {
  PROVIDER_DIALECTS,
  renderName,
} from "./modules/model-catalog/index.js";

const __dir = dirname(fileURLToPath(import.meta.url));
const homeDir = config.PLATFORM_DEV
  ? join(__dir, "../working-dir")
  : AGENT_HOME_DIR;
const workDir = config.PLATFORM_DEV
  ? join(__dir, "../working-dir")
  : AGENT_WORK_DIR;

reportHomeVolumeFullOnCrash(homeDir);

try {
  mkdirSync(workDir, { recursive: true });
} catch (err) {
  process.stderr.write(
    `[server] could not create workDir ${workDir}: ${(err as Error).message}\n`,
  );
}

function skillRefPaths(manifest: RuntimeManifest, home: string): string[] {
  const binding = resolveDrivers(manifest)["skill-ref"] as
    { paths?: unknown } | undefined;
  const raw = Array.isArray(binding?.paths) ? binding.paths : [];
  return raw
    .filter((p): p is string => typeof p === "string")
    .map((p) => expandHome(p, home));
}

const defaultHarness = process.env.PLATFORM_HARNESS ?? "";
const environmentOf = process.env.PLATFORM_ENVIRONMENT_OF ?? "";
const environmentForward =
  environmentOf === ""
    ? null
    : createEnvironmentForward({
        ownPorts: [config.PORT, config.PLATFORM_MODEL_ROUTER_PORT],
      });
const harnessManifests: Record<string, RuntimeManifest> = config.PLATFORM_DEV
  ? {
      [defaultHarness]: loadManifest(
        join(__dir, "../../agents/base/rootfs/app/runtime-manifest.yaml"),
      ),
    }
  : Object.fromEntries(
      Object.entries(
        harnessManifestPaths(join(__dir, ".."), defaultHarness),
      ).map(([harness, path]) => [harness, loadManifest(path)]),
    );
const runtimeManifest = harnessManifests[defaultHarness]!;

const platformAgentId =
  process.env.PLATFORM_AGENT_ID ?? process.env.HOSTNAME ?? "unknown";

const filesService = createFilesService(homeDir);
const harnessClient = createHarnessClient({
  apiServerUrl: config.API_SERVER_URL,
  agentId: platformAgentId,
});

const kbPublish = composeKbPublish({
  workDir,
  homeDir,
  harness: harnessClient,
  log: (msg) => process.stderr.write(`[kb-publish] ${msg}\n`),
});
const artifactApi = composeArtifactApi();
const readSidePaths = skillRefPaths(runtimeManifest, homeDir);
const readSideSet = new Set(readSidePaths);
const seedRoots = skillRefPaths(
  runtimeManifest,
  config.IMAGE_WORKSPACE_DIR,
).filter((p) => !readSideSet.has(p));
const pristineSkillPaths = [...seedRoots, STAGED_SKILLS_DIR];
const stateBackend = createFileDocumentStoreBackend(homeDir);
const envStore = createEnvStateStore(
  homeDir,
  defaultHarness,
  (harness, layers) =>
    homeConnectionEnv({
      harness,
      binding: harnessManifests[harness]?.modelRouter,
      layers,
    }),
);
const browser = composeBrowser({ homeDir, envReader: envStore });
const setupGitCredentialHelper = createGitCredentialHelperSetup(
  envStore,
  (msg) => process.stderr.write(`[git] ${msg}\n`),
);
const changesLog = (msg: string) => process.stderr.write(`[changes] ${msg}\n`);
const changes = composeChanges({
  roots: [workDir, homeDir],
  stateBackend,
  githubToken: () => resolveGitHubToken(envStore.current(), homeDir),
  sessionOf: (id) => (sessionMetadata.get(id) !== undefined ? id : undefined),
  runningSessions: () =>
    Object.keys(sessionMetadata.all()).filter((id) =>
      acpRuntime.isSessionRunning(id),
    ),
  log: changesLog,
});
const gitTraceDir = join(homeDir, ".platform", "git-traces");
const sessionEnvVars = sessionEnvVarsOf(
  Object.values(harnessManifests).map((m) => m.sessionEnvVar),
);
const gitTraces = createGitTraceReader({
  dir: gitTraceDir,
  sessionEnvVars,
  onCommand: (command) => void changes.onGitCommand(command),
  log: changesLog,
});

const skillsLog = (msg: string) => process.stderr.write(`[skills] ${msg}\n`);
const { service: skillsService, reconciler: imageSkillReconciler } =
  composeSkills({
    skillPaths: readSidePaths,
    pristineSkillPaths,
    githubToken: () => resolveGitHubToken(envStore.current(), homeDir),
    spawnEnv: () => mergedSpawnEnv(envStore),
    ...(config.PLATFORM_IMAGE_SKILL_RECONCILE
      ? {
          reconcile: {
            seedRoots,
            stagedRoots: [STAGED_SKILLS_DIR],
            manifestFile: config.SKILL_MANIFEST_FILE,
            stateDir: join(homeDir, ".platform"),
          },
        }
      : {}),
    log: skillsLog,
  });
const importHandlers = createImportHandlers(homeDir, workDir, (msg) =>
  process.stderr.write(`[import] ${msg}\n`),
);
const fileUpload = createFileUploadHandler(homeDir, (msg) =>
  process.stderr.write(`[file-upload] ${msg}\n`),
);
const artifactTouchReporter = createArtifactTouchReporter({
  client: harnessClient,
  log: (msg) => process.stderr.write(`[artifact-touch] ${msg}\n`),
});

const toolApprovalReporter = createToolApprovalReporter({
  client: harnessClient,
  log: (msg) => process.stderr.write(`[tool-approvals] ${msg}\n`),
});

const podServicePath = "/usr/local/bin/pod-service";
const podLog = (msg: string) => process.stderr.write(`[pod-service] ${msg}\n`);
const podService = existsSync(podServicePath)
  ? createPodServiceSupervisor({
      command: podServicePath,
      envReader: envStore,
      log: podLog,
    })
  : null;

const SPAWN_WAIT_MS = 10_000;
const modelCatalog = createModelCatalog({
  envState: () => envStore.state(),
  envReady: envStore.ready,
  discover: createModelDiscovery({
    log: (msg) => process.stderr.write(`[model-catalog] ${msg}\n`),
  }),
  harnesses: Object.fromEntries(
    Object.entries(harnessManifests).map(([name, m]) => [name, m.modelRouter]),
  ),
  table: VENDORED_PRICE_TABLE,
  cachePath: modelCatalogCachePath(homeDir),
  spawnWaitMs: SPAWN_WAIT_MS,
  log: (msg) => process.stderr.write(`${msg}\n`),
});

if (envStore.ready()) void modelCatalog.refresh();
modelCatalog.start();

const modelRouterLog = (msg: string) => process.stderr.write(`${msg}\n`);
const subAgentsRunning = createSubAgentsRunning({
  apiServerUrl: config.API_SERVER_URL,
  agentId: platformAgentId,
  log: (msg) => process.stderr.write(`${msg}\n`),
});
let sessionState: {
  turnRunning: (sessionId: string) => boolean;
  localWork: (sessionId: string) => boolean;
  spawnedBy: (sessionId: string) => string[];
} = { turnRunning: () => false, localWork: () => false, spawnedBy: () => [] };
// UNIT_BOUNDARY_DESCRIPTION: runs the platform ended while their prompt still waited behind another turn of its session; such a turn is cancelled as it starts.
const cancelledRuns = new Set<string>();
const invocationWatch = createInvocationWatch({
  reporter: {
    report: (input) =>
      harnessClient.runtime.v1.reportEvent.mutate(input) as Promise<void>,
  },
  turnRunning: (sessionId) => sessionState.turnRunning(sessionId),
  localWork: (sessionId) => sessionState.localWork(sessionId),
  subAgentsRunning: (sessionId) =>
    subAgentsRunning(sessionState.spawnedBy(sessionId)),
  log: (msg) => process.stderr.write(`${msg}\n`),
});
const scheduleRunReport = createScheduleRunReport({
  fireEventOf: (sessionId) => sessionMetadata.get(sessionId)?.meta.fireEvent,
  forgetFireEvent: (sessionId) => sessionMetadata.clearFireEvent(sessionId),
  reporter: {
    report: (input) =>
      harnessClient.runtime.v1.reportEvent.mutate(input) as Promise<void>,
  },
  log: (msg) => process.stderr.write(`${msg}\n`),
});
const modelCallExporter = createModelCallExporter({
  envState: () => envStore.state(),
  log: modelRouterLog,
});
/**
 * UNIT_BOUNDARY_DESCRIPTION: the lease router and the Session metadata are
 * composed after the Model Router, so their lookups are bound once they exist.
 */
let sessionChoiceOf: ((sessionId: string) => SessionChoice) | null = null;
let isRuntimeSession: ((sessionId: string) => boolean) | null = null;
let runningSessionsOf: ((harness: string) => string[]) | null = null;
const TERMINAL_PIN_REFRESH_MS = 2_000;
const terminalSessionOf = createTerminalSessionLookup(
  Object.values(harnessManifests).flatMap((m) =>
    m.terminalSessionPins ? [expandHome(m.terminalSessionPins, homeDir)] : [],
  ),
  TERMINAL_PIN_REFRESH_MS,
);
const modelRouter = composeModelRouter({
  leaseEnv: (harness) => envStore.forLease({ harness, provider: null }),
  sessionModelOf: (sessionId) => {
    const choice = sessionChoiceOf?.(sessionId);
    const subagentModel = choice?.settings?.subagentModel ?? null;
    const subagentEffort = choice?.settings?.subagentEffort ?? null;
    if (!choice?.model && !subagentModel && !subagentEffort) return null;
    return { model: choice?.model ?? null, subagentModel, subagentEffort };
  },
  isSession: (sessionId) => isRuntimeSession?.(sessionId) ?? true,
  terminalSessionOf,
  runningSessionsOf: (harness) => runningSessionsOf?.(harness) ?? [],
  callerSessions: createCallerSessionLookup({
    variables: sessionEnvVars,
    log: modelRouterLog,
  }),
  turnStartedAt: (sessionId) => {
    const at = sessionMetadata.get(sessionId)?.runStartedAt;
    return at === undefined ? null : Date.parse(at);
  },
  callCosts: (routerCallIds) =>
    harnessClient.spend.v1.callCosts.mutate({ routerCallIds }),
  catalog: modelCatalog,
  envState: () => envStore.state(),
  harnesses: Object.fromEntries(
    Object.entries(harnessManifests).map(([name, m]) => [name, m.modelRouter]),
  ),
  defaultHarness,
  port: config.PLATFORM_MODEL_ROUTER_PORT,
  onCall: (record) => modelCallExporter.record(record),
  onCallStarted: (session) => invocationWatch.modelCallStarted(session),
  onCallEnded: (session, answered) =>
    invocationWatch.modelCallEnded(session, answered),
  onRefused: ({ session, ...error }) =>
    invocationWatch.modelError(session, error),
  log: modelRouterLog,
});
await modelRouter.listen();
const grantedAliases = (): string[] => [
  ...new Set(
    envStore.state().providers.flatMap((l) => {
      const alias = l.template ? aliasForTemplateId(l.template) : null;
      return alias ? [alias] : [];
    }),
  ),
];
const aliasOfConnection = (connectionId: string): string | null => {
  const layer = envStore.state().providers.find((l) => l.id === connectionId);
  return layer?.template ? aliasForTemplateId(layer.template) : null;
};
/**
 * UNIT_BOUNDARY_DESCRIPTION: the env a native provider Connection gives a
 * harness process. A Bedrock Connection's calls go through the Model Router
 * too, which passes them on unchanged, so the process gets the router as its
 * Bedrock base URL and its calls are booked to their Session like any other.
 */
const layerEnvOf = (layer: {
  id: string;
  template?: string;
  env: Record<string, string>;
}): Record<string, string> =>
  layer.template === BEDROCK_TEMPLATE
    ? { ...layer.env, ...bedrockRouterEnv(modelRouter.baseUrl, layer.id) }
    : layer.env;
const DIRECTORY_WAIT_MS = 2_000;
/**
 * UNIT_BOUNDARY_DESCRIPTION: the env of a provider Connection the router
 * resolves no models for (Bedrock) reaches a harness process only when no
 * granted provider
 * serves that harness through the router, since the harness's shim picks
 * Bedrock whenever it is set; beside a routed provider, a session names
 * Bedrock by its model and runs in a native process of its own.
 */
const unroutedProviderEnv = (harness: string): Record<string, string> => {
  if (routerEnvOf(harness).PLATFORM_MODEL_ROUTER_SERVES) return {};
  return Object.assign(
    {},
    ...envStore.state().providers.flatMap((l) => {
      const alias = l.template ? aliasForTemplateId(l.template) : null;
      const routed = alias !== null && PROVIDER_DIALECTS[alias].length > 0;
      return routed ? [] : [layerEnvOf(l)];
    }),
  ) as Record<string, string>;
};
/**
 * UNIT_BOUNDARY_DESCRIPTION: the Connection a session runs on outside the
 * router, when its model's alias names one the harness's manifest runs
 * natively; a session with no model runs natively when the harness's home
 * provider is such a Connection.
 */
const nativeConnectionOf = (
  harness: string,
  model: string | null,
): string | null => {
  const templates = harnessManifests[harness]?.modelRouter?.native?.templates;
  if (!templates) return null;
  const native = (alias: string) =>
    envStore
      .state()
      .providers.find(
        (l) =>
          l.template !== undefined &&
          templates.includes(l.template) &&
          aliasForTemplateId(l.template) === alias,
      )?.id ?? null;
  if (model) {
    const alias = parseQualifiedModel(model)?.alias;
    return alias ? native(alias) : null;
  }
  const home = HARNESS_HOME_PROVIDERS[harness]?.[0];
  return home ? native(home) : null;
};
/**
 * UNIT_BOUNDARY_DESCRIPTION: a harness whose sessions reach their models
 * through the Model Router needs each session's model; one that runs on a
 * native Connection, or an agent holding no provider whose API the harness
 * speaks, keeps the harness's own model configuration. Before the pod's env
 * arrives nothing is known, so a model is required.
 */
const modelRequired = (harness: string): boolean => {
  const binding = harnessManifests[harness]?.modelRouter;
  if (binding === undefined) return false;
  if (!envStore.ready()) return true;
  return (
    nativeConnectionOf(harness, null) === null &&
    envStore.state().providers.some((l) => {
      const alias = l.template ? aliasForTemplateId(l.template) : null;
      return (
        alias !== null &&
        servesHarness({ dialects: PROVIDER_DIALECTS[alias] }, harness, binding)
      );
    })
  );
};
const nativeEnv = (connectionId: string): Record<string, string> => {
  const layer = envStore.state().providers.find((l) => l.id === connectionId);
  return layer ? layerEnvOf(layer) : {};
};
const renderSessionModel = (
  model: string,
  binding: RuntimeManifest["modelRouter"],
): string => {
  const parsed = parseQualifiedModel(model);
  return parsed ? renderName(parsed, binding) : model;
};
const routerEnvOf = (harness: string): Record<string, string> =>
  routerEnvFor({
    harness,
    binding: harnessManifests[harness]?.modelRouter,
    providers: modelCatalog.providers(),
    port: modelRouter.port,
  });

process.env.PLATFORM_RUNTIME_URL = `http://127.0.0.1:${config.PORT}`;

const processes = prepareProcesses(stateBackend);

let permissionWaitMs: number | undefined;

const {
  runtime: acpRuntime,
  triggerDriver,
  sessionMetadata,
  backgroundWork,
  harnessWork,
  sessions: sessionsService,
  sessionChanges,
  activeTurns,
  undeliveredPrompts,
  subAgentSessions,
  platformMcpEntry,
  warmHistory,
  replayLogs,
} = composeAcp({
  command: config.PLATFORM_DEV
    ? ["npx", "-y", "@agentclientprotocol/claude-agent-acp"]
    : ["/usr/local/bin/harness-chat"],
  workingDir: workDir,
  agentHome: homeDir,
  stateBackend,
  envReader: envStore,
  defaultHarness,
  harnesses: Object.fromEntries(
    Object.entries(harnessManifests).map(([name, manifest]) => {
      const harnessConfig = harnessConfigBindingOf(manifest);
      return [
        name,
        {
          sessionHistory: manifest.sessionHistory,
          ...(manifest.sessionCut && { sessionCut: manifest.sessionCut }),
          ...(manifest.terminalSessionPins && {
            terminalSessionPins: expandHome(
              manifest.terminalSessionPins,
              homeDir,
            ),
          }),
          ...(manifest.terminalSessionsUnlinked && {
            terminalSessionsUnlinked: true,
          }),
          ...(manifest.terminalSessionLogs && {
            terminalSessionLogs: expandHome(
              manifest.terminalSessionLogs,
              homeDir,
            ),
          }),
          sessionModel: sessionModelOf(manifest),
          ...(manifest.modelRouter?.sessionModel && {
            sessionModelFrame: {
              configOption: manifest.modelRouter.sessionModel.configOption,
              render: (model: string) =>
                (manifest.modelRouter?.sessionModel?.valuePrefix ?? "") +
                renderSessionModel(model, manifest.modelRouter),
            },
          }),
          ...(manifest.initializeCapabilities && {
            initialize: manifest.initializeCapabilities as Record<
              string,
              unknown
            >,
          }),
          ...(manifest.harnessState && {
            harnessState: manifest.harnessState,
          }),
          ...(manifest.steering && { steering: manifest.steering }),
          ...(manifest.sessionLoadTimeoutSeconds && {
            loadTimeoutMs: manifest.sessionLoadTimeoutSeconds * 1000,
          }),
          ...(manifest.modelRouter?.nonClaudeModelEnv && {
            nonClaudeModelEnv: manifest.modelRouter.nonClaudeModelEnv,
          }),
          sessionSettings: harnessConfig?.sessionSettings,
          catalog: harnessConfig?.catalog,
          configured: () =>
            harnessConfig
              ? readCurrentValues(harnessConfig, homeDir, (msg) =>
                  process.stderr.write(`[harness-config] ${msg}\n`),
                )
              : { mode: null, model: null },
        },
      ];
    }),
  ),
  keepPolicy: processes.keepPolicy,
  onArtifactTouch: artifactTouchReporter.report,
  agentRequests: toolApprovalReporter,
  permissionWaitMs: () => permissionWaitMs,
  onToolActivity: ({ sessionId }) =>
    void gitTraces.drain().then(() => changes.onToolCallSettled(sessionId)),
  onInvocationTurn: (sessionId, run) => {
    if (cancelledRuns.delete(run)) {
      void triggerDriver.cancel(sessionId);
      return;
    }
    const entry = sessionMetadata.get(sessionId);
    if (entry)
      sessionMetadata.set(sessionId, { ...entry.meta, invocationRun: run });
    invocationWatch.watch(sessionId, run);
  },
  gitTraceEnv: gitTraceEnv(gitTraceDir, sessionEnvVars),
  onTurnOutcome: (sessionId, end) => {
    invocationWatch.turnOutcome(sessionId, end);
    scheduleRunReport.turnOutcome(sessionId, end);
  },
  onResultAccepted: (sessionId) => invocationWatch.resultAccepted(sessionId),
  sessionRepositories: changes.repositoriesOf,
  onPrompt: browser.start,
  beforeFirstPrompt: async (sessionId) => {
    const started = Date.now();
    const registered = await runtimeChannel.sessionDirectory.registered(
      sessionId,
      DIRECTORY_WAIT_MS,
    );
    process.stderr.write(
      `[runtime] session ${sessionId} ${registered ? "registered in" : "not confirmed by"} the session directory after ${Date.now() - started} ms\n`,
    );
  },
  beforeSpawn: async () => {
    await modelCatalog.settled();
    await runtimeChannel.writeModelWindows();
  },
  spawnWorkTimeoutMs: SPAWN_WAIT_MS,
  providerAliases: grantedAliases,
  catalog: modelCatalog,
  aliasOfConnection,
  unroutedProviderEnv,
  routerEnv: routerEnvOf,
  nativeConnectionOf,
  modelRequired,
  nativeEnv,
  leaseIdleMs: config.LEASE_IDLE_MS,
  log: (msg) => process.stderr.write(`[acp] ${msg}\n`),
});

sessionChoiceOf = (sessionId) => acpRuntime.sessionChoice(sessionId);
isRuntimeSession = (sessionId) => sessionMetadata.get(sessionId) !== undefined;
void gitTraces
  .start()
  .catch((error: unknown) =>
    changesLog(
      `reading git traces could not start: ${error instanceof Error ? error.message : String(error)}`,
    ),
  );
runningSessionsOf = (harness) =>
  Object.entries(sessionMetadata.all())
    .filter(
      ([sessionId, entry]) =>
        (entry.meta.harness ?? defaultHarness) === harness &&
        acpRuntime.isSessionRunning(sessionId),
    )
    .map(([sessionId]) => sessionId);
sessionState = {
  turnRunning: (sessionId) =>
    acpRuntime.isSessionRunning(sessionId) || acpRuntime.harnessBusy(sessionId),
  localWork: (sessionId) =>
    acpRuntime.toolCallsOpen(sessionId) || backgroundWork.hasWork(sessionId),
  spawnedBy: (sessionId) => subAgentSessions.spawnedBy(sessionId),
};

const {
  service: processesService,
  keepMarks,
  startupItemEnv,
  declareStartupItems,
} = processes.start({
  agentHome: homeDir,
  runtimePid: process.pid,
  harnessWork,
  log: (msg) => process.stderr.write(`[processes] ${msg}\n`),
});

function applyStartupItemEnv(): void {
  startupItemEnv.apply(mergedSpawnEnv(envStore)).catch((err: unknown) => {
    process.stderr.write(
      `[processes] Startup Item env not applied: ${err instanceof Error ? err.message : String(err)}\n`,
    );
  });
}

let recoveryScheduled = false;
function scheduleRecovery(): void {
  if (recoveryScheduled) return;
  recoveryScheduled = true;
  setTimeout(() => {
    void recoverInterruptedTurns({
      store: activeTurns,
      sessionMetadata,
      undeliveredPrompts,
      triggerDriver,
      bindScheduleSession: (scheduleId, sessionId) =>
        runtimeChannel.triggerStateStore.setSessionForSchedule(
          scheduleId,
          sessionId,
        ),
      log: (msg) => process.stderr.write(`[recovery] ${msg}\n`),
    });
  }, 5_000).unref();
}

const reconcileOnState = imageSkillReconciler
  ? (contributions: ApplyStateInput["state"]["contributions"]) => {
      const names = new Set<string>();
      for (const c of contributions) {
        if (c.kind === "skill-ref") names.add(c.name);
      }
      void imageSkillReconciler.run(names);
    }
  : undefined;

const invocationScripts = createInvocationScriptPlugin({
  workDir,
  spawnEnv: () => mergedSpawnEnv(envStore),
  harness: harnessClient.invocations.v1,
  log: (msg) => process.stderr.write(`${msg}\n`),
});

const runtimeChannel = await composeRuntimeChannel({
  subAgentSessions,
  onSessionDefaults: (defaults) => acpRuntime.receiveDefaults(defaults),
  onStartupItems: declareStartupItems,
  onHarnessConfigApplied: (harness) => acpRuntime.recycleHarness(harness),
  manifests: harnessManifests,
  defaultHarness,
  agentHome: homeDir,
  workDir,
  stateBackend,
  harnessClient,
  triggerDriver,
  invocationCancel: {
    cancelRun: async (run) => {
      if (invocationScripts.stop(run)) return { ended: true };
      const sessionId = Object.entries(sessionMetadata.all()).find(
        ([id, entry]) =>
          entry.meta.invocationRun === run && !sessionMetadata.isTombstoned(id),
      )?.[0];
      if (!sessionId) {
        cancelledRuns.add(run);
        return { ended: true };
      }
      invocationWatch.ended(sessionId);
      return { ended: await triggerDriver.cancel(sessionId), sessionId };
    },
  },
  invocationSessions: {
    holds: (sessionId) =>
      sessionMetadata.get(sessionId) !== undefined &&
      !sessionMetadata.isTombstoned(sessionId),
  },
  findSessionByRef: (ref) => sessionMetadata.findByRef(ref),
  recordContinuation: (sessionId, scheduleId) =>
    sessionMetadata.recordContinuation(sessionId, scheduleId),
  readSessions: () =>
    sessionDirectoryEntries(sessionMetadata.all(), (sessionId) =>
      sessionMetadata.isTombstoned(sessionId),
    ),
  envReader: envStore,
  envStale: () => staleEnvReason(envStore.state()),
  catalog: modelCatalog,
  modelRouter: true,
  plugins: [
    createEnvPlugin({
      store: envStore,
      onChange: (change) => {
        acpRuntime.applyEnvChange(change);
        podService?.refreshEnv();
        applyStartupItemEnv();
        void modelCatalog.refreshForEnvChange();
        scheduleRecovery();
      },
    }),
    createFilePlugin(),
    createMcpEntryPlugin({
      onPlatformEntry: (entry) => platformMcpEntry.set(entry),
    }),
    createSkillInstallPlugin({ install: skillsService.install }),
    invocationScripts,
  ],
  onContributionsApplied: setupGitCredentialHelper,
  ...(reconcileOnState && { onSnapshotProcessed: reconcileOnState }),
});

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

const TRPC_MAX_BODY_SIZE = 70 * 1024 * 1024;

const createTrpcContext = (): AgentRuntimeContext => ({
  artifactApi,
  browser: browser.preview,
  changes,
  files: filesService,
  kbPublish: kbPublish.service,
  sessions: sessionsService,
  skills: skillsService,
  runtime: runtimeChannel.service,
  harnessConfig: runtimeChannel.harnessConfig,
  processes: processesService,
});

const trpcHandler = createHTTPHandler({
  router: appRouter,
  createContext: createTrpcContext,
  maxBodySize: TRPC_MAX_BODY_SIZE,
});

sessionChanges.watch(() => runtimeChannel.sessionDirectory.report());
changes.onPullRequestsChanged(() => sessionChanges.announce());

let pullRequestTimer: NodeJS.Timeout | undefined;
sessionChanges.onDemand({
  start: () => {
    if (pullRequestTimer) return;
    pullRequestTimer = setInterval(
      changes.refreshPullRequests,
      PULL_REQUEST_TTL_MS,
    );
    pullRequestTimer.unref?.();
  },
  stop: () => {
    if (pullRequestTimer) clearInterval(pullRequestTimer);
    pullRequestTimer = undefined;
  },
});

function isLoopback(address: string | undefined): boolean {
  return (
    address === "::1" ||
    address?.startsWith("127.") === true ||
    address?.startsWith("::ffff:127.") === true
  );
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    bytes += buf.length;
    if (bytes > 64 * 1024) throw new Error("body too large");
    chunks.push(buf);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

function reply(res: http.ServerResponse, status: number, body: unknown): void {
  res
    .writeHead(status, { "Content-Type": "application/json", ...CORS })
    .end(JSON.stringify(body));
}

function jsonPost<T>(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pattern: RegExp,
  schema: z.ZodType<T>,
  run: (id: string, body: T) => Promise<[number, unknown] | void>,
): boolean {
  const match = req.method === "POST" ? req.url?.match(pattern) : null;
  if (!match) return false;
  void readJsonBody(req)
    .then(async (body) => {
      const outcome = await run(
        decodeURIComponent(match[1] ?? ""),
        schema.parse(body),
      );
      if (outcome === undefined) res.writeHead(204, CORS).end();
      else reply(res, outcome[0], outcome[1]);
    })
    .catch((err: unknown) => reply(res, 400, { error: String(err) }));
  return true;
}

const server = http.createServer((req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, CORS).end();
    return;
  }

  if (req.url === "/healthz") {
    res.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
    return;
  }

  if (environmentForward?.handleRequest(req, res)) return;

  if (req.url === "/api/status") {
    const acp = acpRuntime.status();
    const status = {
      idle:
        acp.idle &&
        !kbPublish.isBusy() &&
        !invocationScripts.isBusy() &&
        !fileUpload.isBusy(),
      backgroundWork: acp.backgroundWork,
      keptProcesses: acp.keptProcesses,
      openLinks: acp.openLinks,
    };
    reply(res, 200, status);
    return;
  }

  if (req.method === "POST" && req.url === "/api/import") {
    void importHandlers.handleImport(req, res);
    return;
  }

  if (req.method === "PUT" && req.url?.split("?")[0] === FILE_UPLOAD_ROUTE) {
    void fileUpload.handleFileUpload(req, res);
    return;
  }

  if (
    jsonPost(
      req,
      res,
      /^\/api\/sessions\/([^/]+)\/background-work$/,
      backgroundWorkReportSchema,
      async (sessionId, report) => {
        backgroundWork.report(sessionId, report.items);
      },
    )
  )
    return;

  if (req.method === "POST" && req.url === "/api/keep-marks") {
    if (!isLoopback(req.socket.remoteAddress)) {
      reply(res, 403, {
        error: "keep marks are taken from inside the agent only",
      });
      return;
    }
    jsonPost(
      req,
      res,
      /^\/api\/keep-marks$/,
      keepMarkRequestSchema,
      async (_id, mark) => {
        const result = await keepMarks.mark(mark);
        return result.ok
          ? [200, result.value]
          : [
              result.error.kind === "NotFound" ? 404 : 409,
              { error: result.error.message },
            ];
      },
    );
    return;
  }

  if (req.url?.startsWith("/api/trpc")) {
    req.url = req.url.replace("/api/trpc", "");
    Object.entries(CORS).forEach(([k, v]) => res.setHeader(k, v));
    trpcHandler(req, res);
    return;
  }

  res.writeHead(404).end();
});

const acpWss = new WebSocketServer({ noServer: true });
const trpcWss = new WebSocketServer({ noServer: true });
const browserWss = new WebSocketServer({ noServer: true });

applyWSSHandler({
  wss: trpcWss,
  router: appRouter,
  createContext: createTrpcContext,
});

acpWss.on("connection", (ws, req: http.IncomingMessage) => {
  const query = new URL(req.url ?? "", "http://localhost").searchParams;
  acpRuntime.attach(createWebSocketChannel(ws), {
    viewer: query.get("passive") !== "1",
    marksSeen: query.get("seen") !== "0",
  });
});

server.on("upgrade", (req, socket, head) => {
  if (environmentForward?.handleUpgrade(req, socket, head)) return;
  const url = new URL(req.url!, `http://${req.headers.host}`);
  if (environmentOf !== "" && url.pathname === "/api/acp") {
    socket.destroy();
  } else if (url.pathname === "/api/acp") {
    acpWss.handleUpgrade(req, socket, head, (ws) =>
      acpWss.emit("connection", ws, req),
    );
  } else if (url.pathname === "/api/browser/display") {
    browser.start();
    browserWss.handleUpgrade(req, socket, head, (ws) =>
      browser.preview.attachDisplay(ws),
    );
  } else if (url.pathname === "/api/trpc-ws") {
    trpcWss.handleUpgrade(req, socket, head, (ws) =>
      trpcWss.emit("connection", ws, req),
    );
  } else {
    socket.destroy();
  }
});

server.requestTimeout = 0;
server.headersTimeout = 60_000;

server.listen(config.PORT, () => {
  process.stderr.write(`Platform on http://localhost:${config.PORT}\n`);

  if (envStore.ready()) {
    podService?.refreshEnv();
    applyStartupItemEnv();
  }

  watchHarnessCatalog({
    catalog: modelCatalog,
    harnesses: Object.keys(harnessManifests),
    changed: () =>
      acpRuntime.applyEnvChange({
        namesChanged: false,
        base: null,
        providers: [],
        harnesses: Object.keys(harnessManifests).map((id) => ({
          id,
          namesChanged: false,
        })),
      }),
  });
  if (environmentOf === "") {
    acpRuntime.prestart();
  }

  if (imageSkillReconciler) {
    const bootState = readSkillInstallBootState(pluginStateRoot(homeDir));
    if (bootState.kind === "corrupt") {
      skillsLog(
        "skipping boot image-skill reconcile: skill-install state unreadable",
      );
    } else {
      void imageSkillReconciler.run(
        new Set(bootState.kind === "ok" ? bootState.installed : []),
      );
    }
  }

  if (environmentOf === "") warmHistory();

  void sweepStaging(homeDir, (msg) =>
    process.stderr.write(`[import] ${msg}\n`),
  );

  void runtimeChannel
    .helloOnBoot({
      agentRuntimeVersion:
        process.env.PLATFORM_AGENT_VERSION ?? "agent-runtime/unknown",
    })
    .then((hello) => {
      permissionWaitMs = hello.permissionWaitMs;
    });

  if (envStore.ready()) scheduleRecovery();
});

if (config.MEM_REAPER && !config.PLATFORM_DEV) {
  startMemReaper({
    thresholdFraction: config.MEM_REAPER_THRESHOLD,
    agentProcesses: [
      ...new Set(
        Object.values(harnessManifests).flatMap((m) => m.agentProcesses),
      ),
    ],
    log: (msg) => process.stderr.write(`[mem-reaper] ${msg}\n`),
  });
}

startRuntimeMetrics();

let shuttingDown = false;
function gracefulShutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  process.stderr.write(`[shutdown] ${signal} received, closing\n`);
  server.close();
  browser.close();
  activeTurns.markStopped();
  acpRuntime.shutdown();
  void replayLogs.closeAll();
  void modelCallExporter.stop();
  setTimeout(() => process.exit(0), 3_000).unref();
}
process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
