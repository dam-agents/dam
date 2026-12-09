import { z } from "zod";
import {
  sessionSettingsSchema,
  toolApprovalSchema,
} from "../harness-config/session-settings.js";
import { startupItemDeclarationSchema } from "../processes/schemas.js";
import { SOURCE_FETCH_MODES } from "../skills/source-fetch.js";
import {
  sessionPurposeSchema,
  sessionTitleSchema,
} from "../sessions/schemas.js";

export const contributionKind = z.enum([
  "env",
  "egress-allow",
  "egress-inject",
  "egress-sign",
  "file",
  "mcp-entry",
  "skill-ref",
]);
export type ContributionKind = z.infer<typeof contributionKind>;

export const eventKind = z.enum([
  "trigger",
  "schedule-reset",
  "workspace-seed",
  "workspace-command",
  "agent-instructions",
  "initialization",
  "harness-config",
  "satellite-outcome",
  "sub-agent-outcome",
  "invocation-script",
  "invocation-cancel",
  "session-message",
  "session-defaults",
  "startup-items",
  "kit-seed",
  "connection-credential-changed",
]);
export type EventKind = z.infer<typeof eventKind>;

export const workspaceMutationEventKinds = [
  "workspace-seed",
  "workspace-command",
] as const satisfies readonly EventKind[];
export type WorkspaceMutationEventKind =
  (typeof workspaceMutationEventKinds)[number];
export function isWorkspaceMutationEventKind(
  kind: string,
): kind is WorkspaceMutationEventKind {
  return (workspaceMutationEventKinds as readonly string[]).includes(kind);
}

export const mergeMode = z.enum([
  "overwrite",
  "section-marker",
  "key-targeted",
  "yaml-fill-if-missing",
]);
export type MergeMode = z.infer<typeof mergeMode>;

export const fileFormat = z.enum(["yaml", "json", "text", "ini", "toml"]);
export type FileFormat = z.infer<typeof fileFormat>;

export const envContribution = z.object({
  kind: z.literal("env"),
  name: z.string().min(1),
  placeholder: z.string(),
  provider: z.string().min(1).optional(),
  providerTemplate: z.string().min(1).optional(),
  harness: z.string().min(1).optional(),
});

const egressPort = z.number().int().min(1).max(65535).optional();

export const egressAllowContribution = z.object({
  kind: z.literal("egress-allow"),
  host: z.string().min(1),
  port: egressPort,
  pathPattern: z.string().optional(),
});

const anchoredPathSegments = /^\/(?:[A-Za-z0-9._~-]+\/)*$/;

const anchoredPath = z
  .string()
  .regex(anchoredPathSegments)
  .refine(
    (p) => p.split("/").every((seg) => seg !== "." && seg !== ".."),
    "path segments must not be relative",
  );

export const pathRewrite = z.object({
  prefix: anchoredPath,
  replacement: anchoredPath,
});

export const egressInjectContribution = z.object({
  kind: z.literal("egress-inject"),
  host: z.string().min(1),
  pathPattern: z.string().optional(),
  pathRewrites: z.array(pathRewrite).min(1).max(8).optional(),
  headerName: z.string().min(1),
  valueFormat: z.string().min(1),
  encoding: z.literal("basic-x-access-token").optional(),
  queryParamName: z
    .string()
    .regex(/^[A-Za-z0-9_.~-]+$/)
    .optional(),
  http2: z.boolean().optional(),
  port: egressPort,
  upgrades: z.boolean().optional(),
  upstreamCa: z.boolean().optional(),
});

export const egressSignContribution = z.object({
  kind: z.literal("egress-sign"),
  host: z.string().min(1),
  port: egressPort,
  pathPattern: z.string().optional(),
  region: z.string().min(1),
  service: z.string().min(1),
});

export const fileContribution = z.object({
  kind: z.literal("file"),
  path: z.string().min(1),
  format: fileFormat,
  mergeMode: mergeMode,
  content: z.unknown().optional(),
});

export const mcpEntryContribution = z.object({
  kind: z.literal("mcp-entry"),
  name: z.string().min(1),
  url: z.string().url(),
  headers: z.record(z.string(), z.string()).optional(),
  /* UNIT_BOUNDARY_DESCRIPTION: how long the harness should wait for one tool call of this server: the gateway's approval hold window, so a call held for the owner's approval does not time out in the client first. Only a Connection's entry has it. */
  toolTimeoutSeconds: z.number().int().positive().optional(),
});

export const skillRefContribution = z.object({
  kind: z.literal("skill-ref"),
  sourceUrl: z.string().min(1),
  name: z.string().min(1),
  version: z.string().min(1),
  path: z.string().optional(),
  fetch: z.enum(SOURCE_FETCH_MODES).optional(),
});

export const contribution = z.discriminatedUnion("kind", [
  envContribution,
  egressAllowContribution,
  egressInjectContribution,
  egressSignContribution,
  fileContribution,
  mcpEntryContribution,
  skillRefContribution,
]);
export type Contribution = z.infer<typeof contribution>;

export const SESSION_REF_HEADER = "x-platform-session-ref";
/**
 * UNIT_BOUNDARY_DESCRIPTION: the field the api-server sets in the answer to
 * an accepted report_result, which the target's runtime reads in the tool
 * output to learn its run has a result. The answer to an accepted ask_owner
 * carries it too: that run has ended as well, on a question for its owner,
 * and its turn ending without a result is no failure.
 */
export const RESULT_ACCEPTED_FIELD = "invocationResultAccepted";
export const PLATFORM_MCP_ENTRY_NAME = "platform-outbound";

export const onceOriginMode = z.enum(["continue", "report"]);
export type OnceOriginMode = z.infer<typeof onceOriginMode>;

export const onceOrigin = z.object({
  sessionRef: z.string().min(1),
  mode: onceOriginMode,
  name: z.string().min(1),
});
export type OnceOrigin = z.infer<typeof onceOrigin>;

export const triggerEventPayload = z.object({
  scheduleId: z.string().min(1),
  task: z.string().min(1),
  sessionMode: z.enum(["continuous", "fresh"]).optional(),
  once: z.literal(true).optional(),
  invocation: z.literal(true).optional(),
  invocationSession: z.string().min(1).optional(),
  origin: onceOrigin.optional(),
  harness: z.string().min(1).optional(),
  provider: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  sessionTitle: z.string().min(1).optional(),
  settings: sessionSettingsSchema.optional(),
  mcpServers: z.array(z.unknown()).optional(),
  precheck: z.string().min(1).optional(),
  fireAt: z.string().datetime({ offset: true }).optional(),
  lastRunAt: z.string().datetime({ offset: true }).optional(),
  onDefault: z.literal(true).optional(),
});
export type TriggerEventPayload = z.infer<typeof triggerEventPayload>;

export const sessionDefaultKind = z.enum(["chat", "channel", "scheduled"]);
export type SessionDefaultKind = z.infer<typeof sessionDefaultKind>;

export const sessionDefaultPair = z.object({
  harness: z.string().min(1),
  provider: z.string().min(1).nullable(),
  model: z.string().min(1).nullable(),
  settings: sessionSettingsSchema.optional(),
});
export type SessionDefaultPair = z.infer<typeof sessionDefaultPair>;

export const sessionDefaultsEventPayload = z.object({
  chat: sessionDefaultPair.nullable(),
  channel: sessionDefaultPair.nullable(),
  scheduled: sessionDefaultPair.nullable(),
  toolApproval: toolApprovalSchema.nullish().catch(null),
});
export type SessionDefaultsEventPayload = z.infer<
  typeof sessionDefaultsEventPayload
>;

export const sessionDefaultsEvent = z.object({
  id: z.string().min(1),
  kind: z.literal("session-defaults"),
  version: z.number().int().nonnegative(),
  expiresAt: z.string().datetime({ offset: true }),
  payload: sessionDefaultsEventPayload,
});

export const triggerEvent = z.object({
  id: z.string().min(1),
  kind: z.literal("trigger"),
  version: z.number().int().nonnegative(),
  expiresAt: z.string().datetime({ offset: true }),
  payload: triggerEventPayload,
});

export const eventOutcome = z.enum(["ok", "declined", "failed"]);
export type EventOutcome = z.infer<typeof eventOutcome>;

export const eventStage = z.enum(["decide", "run"]);
export type EventStage = z.infer<typeof eventStage>;

export const eventReportInput = z.object({
  eventId: z.string().min(1),
  outcome: eventOutcome,
  detail: z.string().max(2_000).optional(),
  stage: eventStage.optional(),
  sessionId: z.string().min(1).optional(),
});
export type EventReportInput = z.infer<typeof eventReportInput>;

export const scheduleResetEventPayload = z.object({
  scheduleId: z.string().min(1),
});
export type ScheduleResetEventPayload = z.infer<
  typeof scheduleResetEventPayload
>;

export const scheduleResetEvent = z.object({
  id: z.string().min(1),
  kind: z.literal("schedule-reset"),
  version: z.number().int().nonnegative(),
  expiresAt: z.string().datetime({ offset: true }),
  payload: scheduleResetEventPayload,
});

export const workspaceSeedEventPayload = z.object({
  url: z.string().min(1),
  ref: z.string().min(1).optional(),
  commit: z.string().min(1).optional(),
  branch: z.string().min(1).optional(),
  into: z.enum(["work", "home"]).optional(),
});
export type WorkspaceSeedEventPayload = z.infer<
  typeof workspaceSeedEventPayload
>;

export const workspaceSeedEvent = z.object({
  id: z.string().min(1),
  kind: z.literal("workspace-seed"),
  version: z.number().int().nonnegative(),
  expiresAt: z.string().datetime({ offset: true }),
  payload: workspaceSeedEventPayload,
});

/**
 * UNIT_BOUNDARY_DESCRIPTION: the repository of a Starter Kit applied to an
 * Agent that already exists. Unlike a create's seed it never overwrites: a
 * checkout of the kit's own repository is adopted as it is, any other
 * checkout is refused, and so is a home that already holds one of the
 * repository's files. The runtime answers through an event report, whose
 * detail on success is the commit the agent now shares with the kit.
 */
export const kitSeedEventPayload = z.object({
  url: z.string().min(1),
  branch: z.string().min(1).optional(),
  commit: z.string().min(1).optional(),
  into: z.enum(["work", "home"]),
});
export type KitSeedEventPayload = z.infer<typeof kitSeedEventPayload>;

export const kitSeedEvent = z.object({
  id: z.string().min(1),
  kind: z.literal("kit-seed"),
  version: z.number().int().nonnegative(),
  expiresAt: z.string().datetime({ offset: true }),
  payload: kitSeedEventPayload,
});

export const workspaceCommandEventPayload = z.object({
  command: z.string().min(1),
});

export const workspaceCommandEvent = z.object({
  id: z.string().min(1),
  kind: z.literal("workspace-command"),
  version: z.number().int().nonnegative(),
  expiresAt: z.string().datetime({ offset: true }),
  payload: workspaceCommandEventPayload,
});

export const startupItemsEventPayload = z.object({
  kit: z.string().min(1),
  items: z.array(startupItemDeclarationSchema).min(1),
});
export type StartupItemsEventPayload = z.infer<typeof startupItemsEventPayload>;

export const startupItemsEvent = z.object({
  id: z.string().min(1),
  kind: z.literal("startup-items"),
  version: z.number().int().nonnegative(),
  expiresAt: z.string().datetime({ offset: true }),
  payload: startupItemsEventPayload,
});

export const agentInstructionsEventPayload = z.object({
  content: z.string(),
});

export const agentInstructionsEvent = z.object({
  id: z.string().min(1),
  kind: z.literal("agent-instructions"),
  version: z.number().int().nonnegative(),
  expiresAt: z.string().datetime({ offset: true }),
  payload: agentInstructionsEventPayload,
});

export const initializationEventPayload = z.object({
  task: z.string().min(1),
  harness: z.string().min(1).optional(),
  provider: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  settings: sessionSettingsSchema.optional(),
  purpose: sessionPurposeSchema.optional(),
  title: sessionTitleSchema.optional(),
});

export const initializationEvent = z.object({
  id: z.string().min(1),
  kind: z.literal("initialization"),
  version: z.number().int().nonnegative(),
  expiresAt: z.string().datetime({ offset: true }),
  payload: initializationEventPayload,
});

export const harnessConfigEventPayload = z.object({
  harness: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  mode: z.string().min(1).optional(),
  configOptions: z.record(z.string().min(1), z.string()).optional(),
  unset: z.array(z.string().min(1)).optional(),
});
export type HarnessConfigEventPayload = z.infer<
  typeof harnessConfigEventPayload
>;

export const harnessConfigEvent = z.object({
  id: z.string().min(1),
  kind: z.literal("harness-config"),
  version: z.number().int().nonnegative(),
  expiresAt: z.string().datetime({ offset: true }),
  payload: harnessConfigEventPayload,
});

/**
 * UNIT_BOUNDARY_DESCRIPTION: the agent's saved default an outcome turn runs
 * on when it opens a new Session, so no model nobody chose runs it.
 */
const outcomePair = {
  harness: z.string().min(1).optional(),
  provider: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  settings: sessionSettingsSchema.optional(),
};

export const satelliteOutcomeEventPayload = z.object({
  task: z.string().min(1),
  refs: z.array(z.string().min(1)).min(1),
  ...outcomePair,
});
export type SatelliteOutcomeEventPayload = z.infer<
  typeof satelliteOutcomeEventPayload
>;

export const satelliteOutcomeEvent = z.object({
  id: z.string().min(1),
  kind: z.literal("satellite-outcome"),
  version: z.number().int().nonnegative(),
  expiresAt: z.string().datetime({ offset: true }),
  payload: satelliteOutcomeEventPayload,
});

export const subAgentOutcomeEventPayload = z.object({
  task: z.string().min(1),
  ids: z.array(z.string().min(1)).min(1),
  ...outcomePair,
});
export type SubAgentOutcomeEventPayload = z.infer<
  typeof subAgentOutcomeEventPayload
>;

export const subAgentOutcomeEvent = z.object({
  id: z.string().min(1),
  kind: z.literal("sub-agent-outcome"),
  version: z.number().int().nonnegative(),
  expiresAt: z.string().datetime({ offset: true }),
  payload: subAgentOutcomeEventPayload,
});

export const invocationScriptEventPayload = z.object({
  command: z.string().min(1),
  deadline: z.string().datetime({ offset: true }),
  reportBy: z.string().datetime({ offset: true }),
});
export type InvocationScriptEventPayload = z.infer<
  typeof invocationScriptEventPayload
>;

export const invocationScriptEvent = z.object({
  id: z.string().min(1),
  kind: z.literal("invocation-script"),
  version: z.number().int().nonnegative(),
  expiresAt: z.string().datetime({ offset: true }),
  payload: invocationScriptEventPayload,
});

/**
 * UNIT_BOUNDARY_DESCRIPTION: ends one run of a sub-agent that may still be
 * working after the platform failed it: the turn of the session that run
 * started or continued is cancelled, or its script is killed. Other runs in
 * the machine go on.
 */
export const invocationCancelEventPayload = z.object({
  run: z.string().min(1),
});
export type InvocationCancelEventPayload = z.infer<
  typeof invocationCancelEventPayload
>;

export const invocationCancelEvent = z.object({
  id: z.string().min(1),
  kind: z.literal("invocation-cancel"),
  version: z.number().int().nonnegative(),
  expiresAt: z.string().datetime({ offset: true }),
  payload: invocationCancelEventPayload,
});

/**
 * UNIT_BOUNDARY_DESCRIPTION: a message one of the agent's Sessions sends into
 * another of its Sessions through the send_session_message tool. `from` names
 * the sending Session as the platform resolved it, never as the sender wrote
 * it, so the receiving turn can tell who is talking. A `notice` is the
 * platform telling a sender that its message was not delivered; nothing is
 * sent back when a notice itself fails, so notices never loop.
 */
export const sessionMessageEventPayload = z.object({
  sessionId: z.string().min(1),
  text: z.string().min(1).max(20_000),
  from: z.object({
    sessionId: z.string().min(1).optional(),
    title: z.string().optional(),
    type: z.string().optional(),
  }),
  notice: z.literal(true).optional(),
});
export type SessionMessageEventPayload = z.infer<
  typeof sessionMessageEventPayload
>;

export const sessionMessageEvent = z.object({
  id: z.string().min(1),
  kind: z.literal("session-message"),
  version: z.number().int().nonnegative(),
  expiresAt: z.string().datetime({ offset: true }),
  payload: sessionMessageEventPayload,
});

export const connectionCredentialChangedEventPayload = z.object({
  connectionId: z.string().min(1),
});
export type ConnectionCredentialChangedEventPayload = z.infer<
  typeof connectionCredentialChangedEventPayload
>;

export const connectionCredentialChangedEvent = z.object({
  id: z.string().min(1),
  kind: z.literal("connection-credential-changed"),
  version: z.number().int().nonnegative(),
  expiresAt: z.string().datetime({ offset: true }),
  payload: connectionCredentialChangedEventPayload,
});

export const event = z.discriminatedUnion("kind", [
  triggerEvent,
  scheduleResetEvent,
  workspaceSeedEvent,
  workspaceCommandEvent,
  agentInstructionsEvent,
  initializationEvent,
  harnessConfigEvent,
  satelliteOutcomeEvent,
  subAgentOutcomeEvent,
  invocationScriptEvent,
  invocationCancelEvent,
  sessionMessageEvent,
  sessionDefaultsEvent,
  startupItemsEvent,
  kitSeedEvent,
  connectionCredentialChangedEvent,
]);
export type Event = z.infer<typeof event>;

export const harnessConfigChoice = z.object({
  value: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  needsApproval: z.boolean().optional(),
});
export type HarnessConfigChoice = z.infer<typeof harnessConfigChoice>;

export const harnessConfigOptionGroup = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  category: z.string().min(1),
  default: z.string().min(1).optional(),
  choices: z.array(harnessConfigChoice),
  subagents: z.boolean().optional(),
});

export const harnessConfigCatalog = z.object({
  options: z.array(harnessConfigOptionGroup),
  modelConstraints: z
    .record(z.string().min(1), z.record(z.string().min(1), z.array(z.string())))
    .optional(),
});
export type HarnessConfigCatalog = z.infer<typeof harnessConfigCatalog>;

export const harnessConfigCurrent = z.object({
  model: z.string().nullable(),
  mode: z.string().nullable(),
  configOptions: z.record(z.string().min(1), z.string()),
  availableModels: z.array(harnessConfigChoice).nullable().optional(),
  defaultModel: z.string().nullable().optional(),
});
export type HarnessConfigCurrent = z.infer<typeof harnessConfigCurrent>;

export const harnessConfigCurrentByHarness = z.record(
  z.string(),
  harnessConfigCurrent,
);

export const harnessCapability = z.object({
  name: z.string().min(1),
  harnessConfig: z.boolean(),
  harnessConfigCatalog: harnessConfigCatalog.optional(),
  sessionModel: z.boolean(),
  sessionSettings: z.array(z.string().min(1)).optional(),
  derivedStartMode: z.array(z.string().min(1)).optional(),
  nativeTemplates: z.array(z.string().min(1)).optional(),
  platformSubagentSettings: z.boolean().optional(),
});
export type HarnessCapability = z.infer<typeof harnessCapability>;
export function routesSessionPairs(
  carried: readonly Pick<
    HarnessCapability,
    "harnessConfig" | "sessionSettings"
  >[],
): boolean {
  return !carried.some((h) => h.harnessConfig && !h.sessionSettings);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: whether the runtime's hello claims an in-pod
 * Model Router, which makes a session's model a provider-qualified name
 * chosen per turn; readers keep the pre-router behaviour for an agent that
 * does not claim it.
 */
export function routesByModelName(capabilities: unknown): boolean {
  return (
    (capabilities as { modelRouter?: unknown } | null)?.modelRouter === true
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: whether the runtime's hello claims an image
 * that ships the agent-cost-review skill and opens a cost-review Session
 * as its own kind, so the platform offers the review only where it can run.
 */
export function supportsCostReview(capabilities: unknown): boolean {
  const level = (capabilities as { costReview?: unknown } | null)?.costReview;
  return typeof level === "number" && level >= 1;
}

function advertisedKinds<T extends string>(known: readonly T[]) {
  const recognised = new Set<string>(known);
  return z
    .array(z.string())
    .transform((kinds) =>
      kinds.filter((kind): kind is T => recognised.has(kind)),
    );
}

export const capabilities = z.object({
  contributions: advertisedKinds(contributionKind.options),
  events: advertisedKinds(eventKind.options),
  harnessConfig: z.boolean().optional(),
  harnessConfigCatalog: harnessConfigCatalog.optional(),
  sessionModel: z.boolean().optional(),
  defaultHarness: z.string().optional(),
  harnesses: z.array(harnessCapability).optional(),
  kbPublish: z.number().int().optional(),
  costReview: z.number().int().optional(),
  liveUpdates: z.boolean().optional(),
  modelRouter: z.boolean().optional(),
});
export type Capabilities = z.infer<typeof capabilities>;

export interface RuntimeFeatures {
  liveUpdates: boolean | null;
}

const runtimeFeatureFlags = z.looseObject({
  liveUpdates: z.boolean().optional().catch(undefined),
});

export function runtimeFeaturesOf(caps: unknown): RuntimeFeatures {
  if (caps == null) return { liveUpdates: null };
  const parsed = runtimeFeatureFlags.safeParse(caps);
  return { liveUpdates: parsed.success && parsed.data.liveUpdates === true };
}

export const stateSlice = z.object({
  contributions: z.array(contribution),
  hash: z.string().min(1),
});

export const applyStateInput = z.object({
  version: z.number().int().positive(),
  state: stateSlice,
  events: z.array(event),
});
export type ApplyStateInput = z.infer<typeof applyStateInput>;

export const driverFailure = z.object({
  kind: contributionKind,
  message: z.string().min(1),
});
export type DriverFailure = z.infer<typeof driverFailure>;

export const applyStateResult = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ok"),
    appliedVersion: z.number().int().nonnegative(),
    appliedHash: z.string().min(1).nullable(),
    failures: z.array(driverFailure).default([]),
    settledEvents: z.array(z.string()).default([]),
    harnessConfigCurrent: harnessConfigCurrent.optional(),
    harnessConfigCurrentByHarness: harnessConfigCurrentByHarness.optional(),
  }),
  z.object({
    status: z.literal("stale"),
    appliedVersion: z.number().int().nonnegative(),
    settledEvents: z.array(z.string()).default([]),
    harnessConfigCurrent: harnessConfigCurrent.optional(),
    harnessConfigCurrentByHarness: harnessConfigCurrentByHarness.optional(),
  }),
]);
export type ApplyStateResult = z.infer<typeof applyStateResult>;

export const helloInput = z.object({
  lastAppliedVersion: z.number().int().nonnegative().optional(),
  lastAppliedHash: z.string().optional(),
  protocolVersion: z.literal("v1"),
  agentRuntimeVersion: z.string(),
  capabilities,
  harnessConfigCurrent: harnessConfigCurrent.optional(),
  harnessConfigCurrentByHarness: harnessConfigCurrentByHarness.optional(),
});
export type HelloInput = z.infer<typeof helloInput>;

export const helloResult = z.object({
  version: z.number().int().positive().optional(),
  state: stateSlice.optional(),
  events: z.array(event),
  permissionWaitMs: z.number().int().positive().optional(),
});
export type HelloResult = z.infer<typeof helloResult>;
