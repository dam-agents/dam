import { randomBytes } from "node:crypto";
import { match } from "ts-pattern";

import {
  isNonNullObject,
  isRequest,
  isResponse,
  parseFrame,
  stampedSenderOf,
  type JsonRpcFrame,
} from "api-server-api";
import type { PromptQueueStore } from "./prompt-queue-store.js";
import type { ClientChannel } from "../infrastructure/client-channel.js";
import type { SessionDefaultsStore } from "../infrastructure/session-defaults-store.js";
import type {
  PlatformSessionMeta,
  SessionMetadataStore,
} from "../infrastructure/session-metadata-store.js";
import type { BackgroundWorkRegistry } from "./background-work-registry.js";
import type {
  AcpRuntime,
  AcpRuntimeStatus,
} from "./acp-runtime/acp-runtime.js";
import type { AgentRequestObserver } from "./acp-runtime/pending-agent-requests.js";
import type { ServedSteers } from "./acp-runtime/served-steers.js";
import {
  CONFIGURE_SESSION_METHOD,
  isPlatformSubagentSetting,
  NO_MODEL_REASON,
  PIN_MODEL_METHOD,
  PROVIDER_LISTING_FAILED_REASON,
  sessionTypeSchema,
  sessionDefaultKind,
  sessionSettingsSchema,
  type SessionDefaultKind,
  type SessionDefaultsEventPayload,
  type SessionSettings,
} from "agent-runtime-api";
import {
  parseQualifiedModel,
  RUN_ENDED_CAPABILITY,
  SERVES_STEERING_CAPABILITY,
  STEER_METHOD,
  type ListingFailure,
} from "api-server-api";
import type { EnvChange } from "../../runtime-channel/drivers/env-plugin.js";
import type { KeepPolicy } from "../../processes/index.js";
import { platformOf, withPlatform } from "../domain/platform-meta.js";
import {
  PAGE_CONVERSATION_WRITE_REFUSED,
  takesSender,
} from "../domain/page-conversation-writer.js";
import { listingFailureMessage } from "../../model-catalog/domain/listing-failure.js";

export interface LeasePair {
  harness: string;
  settings?: SessionSettings;
  native?: string;
  env?: Record<string, string>;
}

export interface SessionChoice {
  harness: string;
  model: string | null;
  settings?: SessionSettings;
  revoked?: string;
}

export const PROVIDER_REMOVED_REASON = "provider-removed";

export interface LeaseRouterStatus extends AcpRuntimeStatus {
  keptProcesses: number;
  openLinks: number;
}

export interface LeaseRouterDeps {
  defaultHarness: string;
  servedSteers?: ServedSteers;
  harnessKnown: (harness: string) => boolean;
  providerAliases: () => string[];
  aliasOfConnection: (connectionId: string) => string | null;
  nativeConnectionOf?: (harness: string, model: string | null) => string | null;
  modelEnvOf?: (
    harness: string,
    model: string | null,
    settings: SessionSettings | undefined,
  ) => Record<string, string> | undefined;
  modelRequired: (harness: string) => boolean;
  modelUsable?: (harness: string, model: string) => boolean;
  /* UNIT_BOUNDARY_DESCRIPTION: why the provider behind a model (or, with no model, the one provider that could serve the harness) failed its last listing and does not hold the model among its kept entries; null when the model is served, unknown, or run natively. */
  listingFailure?: (
    model: string | null,
    harness: string,
  ) => { displayName: string; failure: ListingFailure } | null;
  /* UNIT_BOUNDARY_DESCRIPTION: asks the model catalog to list a failed provider again soon, without opening the spawn wait and without multiplying listings on repeated refusals; the refusal itself never waits for it. */
  retrySoon?: () => void;
  automaticModel?: (
    harness: string,
    preferAliases: readonly string[],
  ) => string | null;
  onCatalogChange?: (listener: () => void) => () => void;
  envReady?: () => boolean;
  envWaitMs?: number;
  settingScope?: (harness: string, id: string) => "process" | "session" | null;
  settingsError?: (
    harness: string,
    settings: SessionSettings,
    model: string | null,
  ) => string | undefined;
  initializeFor: (harness: string) => Record<string, unknown> | null;
  listSessions: (isRunning: (sessionId: string) => boolean) => unknown;
  sessionMetadata: SessionMetadataStore;
  sessionDefaults?: SessionDefaultsStore;
  backgroundWork: BackgroundWorkRegistry;
  keepPolicy: Pick<KeepPolicy, "keptProcessCount" | "openLinkCount">;
  agentRequests: AgentRequestObserver;
  createRuntime: (
    pair: LeasePair,
    scoped: {
      pair: () => LeasePair;
      backgroundWork: BackgroundWorkRegistry;
      onHarnessExited: () => void;
      harnessSpawned: () => void;
      agentRequests: AgentRequestObserver;
      owns: (sessionId: string) => boolean;
      originOf: (channel: ClientChannel) => unknown;
      channelFor: (origin: unknown) => ClientChannel | null;
    },
  ) => AcpRuntime;
  queues?: PromptQueueStore;
  idleCheckMs?: number;
  leaseIdleMs?: number;
  log: (msg: string) => void;
}

export interface LeaseRouter extends AcpRuntime {
  status(): LeaseRouterStatus;
  applyEnvChange(change: EnvChange): void;
  recycleHarness(harness: string): void;
  leases(): LeasePair[];
  sessionChoice(sessionId: string): SessionChoice;
  modelMissing(sessionId: string): boolean;
  /* UNIT_BOUNDARY_DESCRIPTION: whether the Session's model can run a turn now; false when no provider serves it, and a rejection carrying the refusal when its provider failed to list and does not hold the model, so a run started by the platform fails with what a person can fix instead of a prompt no harness would answer. */
  modelReady(sessionId: string): Promise<boolean>;
  receiveDefaults(defaults: SessionDefaultsEventPayload): void;
  defaults(): SessionDefaultsEventPayload | null;
}

interface Lease {
  key: string;
  process: number;
  pair: LeasePair;
  runtime: AcpRuntime;
  channels: Map<ClientChannel, VirtualChannel>;
  idleSince: number | null;
}

interface VirtualChannel extends ClientChannel {
  deliver(data: string): void;
  fireClose(): void;
  quiet: boolean;
  used: boolean;
}

interface Attachment {
  viewer: boolean;
  marksSeen: boolean;
  initialize: unknown;
}

const DEFAULT_IDLE_CHECK_MS = 30_000;
const DEFAULT_LEASE_IDLE_MS = 10 * 60_000;
const DEFAULT_MODEL_WAIT_MS = 30_000;
const SWALLOWED_ID_PREFIX = "platform-lease-";
const ROUTED_ID = /^platform-lease-in-([0-9a-f]+)-(\d+)-(.+)$/s;
const REWRITE_FROM_METHOD = "platform/rewriteFrom";

const keyOf = (pair: LeasePair): string =>
  JSON.stringify([
    pair.harness,
    ...(pair.settings && Object.keys(pair.settings).length > 0
      ? [Object.entries(pair.settings).sort()]
      : []),
    ...(pair.native ? [{ native: pair.native }] : []),
    ...(pair.env ? [{ env: Object.entries(pair.env).sort() }] : []),
  ]);

/**
 * UNIT_BOUNDARY_DESCRIPTION: Claude Code's picker sends names under its
 * `claude/` prefix and lowercased, and the api-server sends them bare of it;
 * both mean the same catalog entry. A bare name stays as it is.
 */
export function canonicalModel(model: string): string {
  const parsed = parseQualifiedModel(model, { claudePrefix: true });
  return parsed ? `${parsed.alias}/${parsed.upstreamId}` : model;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: holds one harness process per (harness,
 * process-scoped session settings); the model is a per-turn choice the Model
 * Router routes on, not a fact of a process. There is no default lease: a
 * process starts on the first frame naming a session on its harness and goes
 * away once idle, so frames naming no session (`initialize`, `session/list`)
 * are answered here from the manifest and the session metadata; a
 * `session/list` naming a harness in `_meta.platform` reaches that harness,
 * which alone knows a terminal session's title. Each lease
 * is an unchanged ACP runtime behind a virtual channel per real client, with
 * agent-request ids kept apart across leases: a client sees each request
 * under an id that names this boot and the harness process that asked it, so
 * an id kept from before a restart reaches no process. An answer under
 * that id reaches that process from any connection, because the platform
 * answers a request from its own record, on a connection of its own; a
 * request no client can answer is reported to the platform under that id.
 */
export function createLeaseRouter(deps: LeaseRouterDeps): LeaseRouter {
  const leases = new Map<string, Lease>();
  const attachments = new Map<ClientChannel, Attachment>();
  const movedSessions = new Set<string>();
  const originOfChannel = new WeakMap<ClientChannel, ClientChannel>();
  const pendingRestartListeners: (() => void)[] = [];
  const catalogChange = deps.onCatalogChange?.(releaseOnChange);
  const leaseIdleMs = deps.leaseIdleMs ?? DEFAULT_LEASE_IDLE_MS;
  const boot = randomBytes(6).toString("hex");
  let nextProcess = 1;
  let nextSwallowed = 1;

  function ownsSession(lease: Lease, sessionId: string): boolean {
    return keyOf(leasePairOf(sessionChoice(sessionId, false))) === lease.key;
  }

  function scopedBackgroundWork(lease: () => Lease): BackgroundWorkRegistry {
    const shared = deps.backgroundWork;
    const owned = (): string[] =>
      shared
        .reported()
        .map((h) => h.sessionId)
        .filter((sid) => ownsSession(lease(), sid));
    return {
      report: (sid, items) => shared.report(sid, items),
      hasWork: (sid) => shared.hasWork(sid),
      held: () =>
        shared.held().filter((h) => ownsSession(lease(), h.sessionId)),
      reported: () =>
        shared.reported().filter((h) => ownsSession(lease(), h.sessionId)),
      drop: (sid, itemId) => shared.drop(sid, itemId),
      forget: (sid) => shared.forget(sid),
      clear: () => {
        for (const sid of owned()) shared.forget(sid);
      },
      onChange: (cb) => shared.onChange(cb),
    };
  }

  function leaseFor(pair: LeasePair): Lease {
    const key = keyOf(pair);
    const existing = leases.get(key);
    if (existing) return existing;
    let self: Lease | null = null;
    const runtime = deps.createRuntime(pair, {
      pair: () => lease.pair,
      backgroundWork: scopedBackgroundWork(() => self!),
      onHarnessExited: () => {
        deps.log(
          `lease ${lease.key} lost its harness; the next session respawns it`,
        );
        drop(lease);
      },
      harnessSpawned: () => {
        lease.process = nextProcess++;
      },
      agentRequests: unwatchedRequestsOf(() => self!, deps.agentRequests),
      owns: (sessionId) => leaseOfSession(sessionId) === self,
      originOf: (channel) => originOfChannel.get(channel),
      channelFor: (origin) => {
        const real = origin as ClientChannel;
        return self && attachments.has(real) && real.isOpen()
          ? channelOn(real, self)
          : null;
      },
    });
    const lease: Lease = {
      key,
      process: nextProcess++,
      pair,
      runtime,
      channels: new Map(),
      idleSince: null,
    };
    self = lease;
    leases.set(key, lease);
    runtime.onPendingRestartChange(notifyPendingRestart);
    deps.log(`opened lease ${key}`);
    return lease;
  }

  function unwatchedRequestsOf(
    lease: () => Lease,
    report: AgentRequestObserver,
  ): AgentRequestObserver {
    const routed = new Map<unknown, string>();
    const clientIdOf = (id: unknown): string => {
      const known = routed.get(id);
      if (known !== undefined) return known;
      const made = routedId(lease(), id);
      routed.set(id, made);
      return made;
    };
    const settled = (id: unknown): string | undefined => {
      const clientId = routed.get(id);
      routed.delete(id);
      return clientId;
    };
    return {
      held(id, sessionId, line) {
        report.held(clientIdOf(id), sessionId, line);
      },
      waiting(id, sessionId, line, deadline) {
        report.waiting(clientIdOf(id), sessionId, line, deadline);
      },
      answered(id, sessionId, result) {
        const clientId = settled(id);
        if (clientId !== undefined)
          report.answered(clientId, sessionId, result);
      },
      abandoned(id, sessionId) {
        const clientId = settled(id);
        if (clientId !== undefined) report.abandoned(clientId, sessionId);
      },
    };
  }

  function routedId(lease: Lease, id: unknown): string {
    return `${SWALLOWED_ID_PREFIX}in-${boot}-${String(lease.process)}-${JSON.stringify(id)}`;
  }

  function askedBy(
    clientId: string,
  ): { lease: Lease; id: unknown } | "unknown" | null {
    const match = ROUTED_ID.exec(clientId);
    if (!match) return null;
    if (match[1] !== boot) return "unknown";
    const lease = [...leases.values()].find(
      (l) => String(l.process) === match[2],
    );
    if (!lease) return "unknown";
    try {
      return { lease, id: JSON.parse(match[3]!) };
    } catch {
      return "unknown";
    }
  }

  function notifyPendingRestart(): void {
    for (const cb of pendingRestartListeners) cb();
  }

  function drop(lease: Lease): void {
    if (leases.get(lease.key) !== lease) return;
    leases.delete(lease.key);
    if (lease.runtime.pendingRestart() !== null) notifyPendingRestart();
    for (const v of lease.channels.values()) v.quiet = true;
    for (const v of lease.channels.values()) v.fireClose();
    lease.channels.clear();
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a session written before models were
   * qualified carries a bare model and a provider Connection id, so that
   * Connection's alias qualifies the model. With `freeze` the qualified
   * model and harness are written back, so the session never moves again.
   */
  function sessionChoice(sessionId: string, freeze: boolean): SessionChoice {
    const entry = deps.sessionMetadata.get(sessionId);
    const meta = entry?.meta;
    const harness = meta?.harness ?? deps.defaultHarness;
    let model: string | null = meta?.model ?? null;
    let revoked: string | undefined;
    if (model !== null && !parseQualifiedModel(model)) {
      const canonical = canonicalModel(model);
      if (canonical !== model) model = canonical;
    }
    if (
      meta?.provider !== undefined &&
      (model === null || !parseQualifiedModel(model))
    ) {
      const alias = deps.aliasOfConnection(meta.provider);
      if (alias === null) revoked = meta.provider;
      else if (model !== null) model = `${alias}/${model}`;
    }
    if (
      freeze &&
      entry &&
      (meta?.harness !== harness || (model !== null && meta?.model !== model))
    ) {
      deps.sessionMetadata.set(sessionId, {
        ...meta,
        harness,
        ...(model !== null && { model }),
      });
    }
    return {
      harness,
      model,
      ...(meta?.settings && { settings: meta.settings }),
      ...(revoked !== undefined && { revoked }),
    };
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a Connection the harness runs natively is
   * part of the lease key, since such a process gets the Connection's env
   * and not the router. So is the env a routed session's models need at
   * process start, such as Claude Code's server-side auto-mode check turned
   * off for a model that is not Claude.
   */
  function leasePairOf(choice: SessionChoice): LeasePair {
    const own = Object.entries(choice.settings ?? {}).filter(
      ([id]) => deps.settingScope?.(choice.harness, id) === "process",
    );
    const native = deps.nativeConnectionOf?.(choice.harness, choice.model);
    const env = native
      ? undefined
      : deps.modelEnvOf?.(choice.harness, choice.model, choice.settings);
    return {
      harness: choice.harness,
      ...(own.length > 0 && { settings: Object.fromEntries(own) }),
      ...(native && { native }),
      ...(env && Object.keys(env).length > 0 && { env }),
    };
  }

  function revokedAlias(model: string | null): string | null {
    const alias = model ? parseQualifiedModel(model)?.alias : undefined;
    return alias && !deps.providerAliases().includes(alias) ? alias : null;
  }

  function virtualChannel(real: ClientChannel, lease: Lease): VirtualChannel {
    const messageHandlers: ((data: string) => void)[] = [];
    const closeHandlers: (() => void)[] = [];
    let open = true;
    const v: VirtualChannel = {
      quiet: false,
      used: false,
      send(line) {
        if (!real.isOpen()) return;
        if (line.includes(SWALLOWED_ID_PREFIX)) {
          const frame = parseFrame(line);
          if (
            frame &&
            isResponse(frame) &&
            typeof frame.id === "string" &&
            frame.id.startsWith(SWALLOWED_ID_PREFIX)
          )
            return;
        }
        if (line.includes('"method"') && line.includes('"id"')) {
          const frame = parseFrame(line);
          if (frame && isRequest(frame)) {
            real.send(
              JSON.stringify({ ...frame, id: routedId(lease, frame.id) }),
            );
            return;
          }
        }
        real.send(line);
      },
      close(code, reason) {
        if (!open) return;
        open = false;
        if (v.quiet) return;
        if (v.used) {
          real.close(code, reason);
          return;
        }
        if (lease.channels.get(real) === v) lease.channels.delete(real);
        v.fireClose();
      },
      isOpen: () => open && real.isOpen(),
      onMessage(handler) {
        messageHandlers.push(handler);
      },
      onClose(handler) {
        closeHandlers.push(handler);
      },
      deliver(data) {
        for (const h of messageHandlers) h(data);
      },
      fireClose() {
        open = false;
        for (const h of closeHandlers) h();
      },
    };
    return v;
  }

  function channelOn(real: ClientChannel, lease: Lease): VirtualChannel {
    const existing = lease.channels.get(real);
    if (existing) return existing;
    const attachment = attachments.get(real)!;
    const v = virtualChannel(real, lease);
    originOfChannel.set(v, real);
    lease.channels.set(real, v);
    lease.runtime.attach(v, {
      viewer: attachment.viewer,
      marksSeen: attachment.marksSeen,
    });
    if (attachment.initialize !== undefined) {
      v.deliver(
        JSON.stringify({
          jsonrpc: "2.0",
          id: `${SWALLOWED_ID_PREFIX}init-${String(nextSwallowed++)}`,
          method: "initialize",
          params: attachment.initialize,
        }),
      );
    }
    return v;
  }

  function reply(real: ClientChannel, id: unknown, result: unknown): void {
    if (real.isOpen())
      real.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
  }

  function refuse(real: ClientChannel, id: unknown, error: object): void {
    if (real.isOpen()) real.send(JSON.stringify({ jsonrpc: "2.0", id, error }));
  }

  function providerRemoved(provider: string, alias: string | null): object {
    const named = alias === null ? "" : ` (${alias})`;
    return {
      code: -32001,
      message: `This session's model provider${named} was removed from the agent. Attach it again, or start a new session on another provider's model.`,
      data: { platform: { reason: PROVIDER_REMOVED_REASON, provider } },
    };
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a turn on a harness that reaches its models
   * through the Model Router runs on the Session's model, and a run never
   * stops to ask which: the runtime resolves it from the Session's own choice,
   * its kind's default, or the catalog of models its granted providers list
   * for that harness. Only an agent no provider serves refuses, once the wait
   * for a model has passed, and it says that a provider is what is missing.
   */
  function noModel(): object {
    return {
      code: -32001,
      message:
        "This agent has no model provider that serves this session. Connect a model provider on the agent's Providers page.",
      data: { platform: { reason: NO_MODEL_REASON } },
    };
  }

  function providerListingFailed(failed: {
    displayName: string;
    failure: ListingFailure;
  }): object {
    return {
      code: -32001,
      message: listingFailureMessage(failed.displayName, failed.failure),
      data: { platform: { reason: PROVIDER_LISTING_FAILED_REASON } },
    };
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a provider granted or given a new key moments
   * ago is refused until the agent's gateway holds that key, and the catalog
   * lists it again every second meanwhile, so a turn on it waits for that
   * listing like a turn waits for a model, within the same bound, and is
   * refused only when the wait is over.
   */
  const keyPending = (failed: { failure: ListingFailure }): boolean =>
    failed.failure.kind === "key-pending";

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a turn on a model whose provider failed to list
   * is refused at once with what that provider said, and the catalog is nudged
   * to list again, which the refusal never waits for.
   */
  function refuseListing(
    real: ClientChannel,
    frame: JsonRpcFrame & Record<string, unknown>,
    sessionId: string,
    failed: { displayName: string; failure: ListingFailure },
    prompt: boolean,
  ): void {
    deps.retrySoon?.();
    if (prompt) markTurnFailed(sessionId);
    if (isRequest(frame)) {
      refuse(real, frame.id, providerListingFailed(failed));
      return;
    }
    deps.log(
      `dropped a prompt for ${sessionId}: ${failed.displayName} could not list its models`,
    );
  }

  const missesModel = (choice: SessionChoice): boolean =>
    choice.model === null && deps.modelRequired(choice.harness);

  /* UNIT_BOUNDARY_DESCRIPTION: the provider whose failed listing leaves the session unable to run; the catalog names it only when the model identifies one, or when one provider is all its harness could run on. A model the harness runs natively has no listing behind it, so a failed routed listing of the same Connection never refuses it. */
  const listingFailed = (
    choice: SessionChoice,
  ): { displayName: string; failure: ListingFailure } | null => {
    if (
      choice.model !== null &&
      deps.nativeConnectionOf?.(choice.harness, choice.model) != null
    )
      return null;
    return deps.listingFailure?.(choice.model, choice.harness) ?? null;
  };

  function usable(harness: string, model: string | null): boolean {
    if (model === null) return false;
    const alias = aliasOf(model);
    if (alias === undefined) return true;
    if (!deps.providerAliases().includes(alias)) return false;
    return deps.modelUsable?.(harness, model) ?? true;
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a Session cannot run while the model it names
   * serves no provider, whether the catalog lost it or the Connection that
   * served it; one that names no model at all needs nothing when its harness
   * reaches models on its own, so only a harness the Model Router fronts
   * requires one, and a Session whose provider Connection is gone needs one
   * whoever it runs on.
   */
  const unresolved = (choice: SessionChoice): boolean =>
    choice.revoked !== undefined ||
    (choice.model === null
      ? deps.modelRequired(choice.harness)
      : !usable(choice.harness, choice.model));

  interface ResolvedModel {
    model: string;
    settings?: SessionSettings;
    follows?: SessionDefaultKind;
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: the one ordered rule a Session's model
   * resolves through: its own choice while that is usable, else its kind's
   * published default when that runs on its harness and is usable, else a
   * model from the catalog, preferring the providers the default and the
   * Session name. Nothing usable in any of them leaves the frame undecided,
   * for a hold to wait out a catalog or a default that still has to arrive.
   * The follow marker is kept when the kind's default served, since the
   * Session then follows it from its next turn; a default a caller pinned the
   * Session away from (`followsAfter`) is skipped, as the follow rule skips
   * it, and the catalog answers instead.
   */
  function resolvedModel(
    type: string | undefined,
    choice: SessionChoice,
    followsAfter?: number,
  ): ResolvedModel | null {
    if (
      choice.model !== null &&
      choice.revoked === undefined &&
      usable(choice.harness, choice.model)
    )
      return { model: choice.model };
    const kind = defaultKindOfType(type);
    const target = kind ? deps.sessionDefaults?.get()?.[kind] : null;
    const preferred = [aliasOf(target?.model), aliasOf(choice.model)].filter(
      (alias): alias is string => alias !== undefined,
    );
    const stale =
      followsAfter !== undefined &&
      (deps.sessionDefaults?.revision() ?? 0) <= followsAfter;
    if (!stale && target?.model != null && target.harness === choice.harness) {
      const model = canonicalModel(target.model);
      if (usable(choice.harness, model))
        return {
          model,
          ...(choice.settings === undefined &&
            target.settings && { settings: target.settings }),
          ...(kind !== null && { follows: kind }),
        };
    }
    const model = deps.automaticModel?.(choice.harness, preferred) ?? null;
    return model === null ? null : { model };
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a resolved model is the Session's from then
   * on, kept in its metadata as a default is, so a load or a resume after a
   * restart routes back to the same lease. A Session whose turn runs keeps the
   * model that turn started on until it ends, whichever lease it runs on and
   * whatever its pair would name now, so a change neither moves nor re-keys it
   * mid-turn.
   */
  function applyChoiceUpdate(opts: {
    sessionId: string;
    choice: SessionChoice;
    next: SessionChoice;
    from: Lease | undefined;
    blockWhileRunning?: boolean;
    meta: PlatformSessionMeta;
    syncSettings?: () => void;
  }): boolean {
    const moving =
      keyOf(leasePairOf(opts.choice)) !== keyOf(leasePairOf(opts.next));
    if (
      (moving || opts.blockWhileRunning) &&
      opts.from?.runtime.isSessionRunning(opts.sessionId)
    )
      return false;
    deps.sessionMetadata.set(opts.sessionId, opts.meta);
    if (moving) moveSession(opts.sessionId, opts.from);
    else opts.syncSettings?.();
    return true;
  }

  function takeModel(
    sessionId: string,
    choice: SessionChoice,
    resolved: ResolvedModel,
  ): void {
    const entry = deps.sessionMetadata.get(sessionId);
    if (!entry) return;
    const settings = resolved.settings ?? choice.settings ?? {};
    const { model: _model, settings: _settings, ...meta } = entry.meta;
    applyChoiceUpdate({
      sessionId,
      choice,
      next: { ...choice, model: resolved.model, settings },
      from: leaseOfSession(sessionId),
      blockWhileRunning: true,
      meta: {
        ...meta,
        model: resolved.model,
        ...(Object.keys(settings).length > 0 && { settings }),
      },
    });
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a frame whose Session no model can serve yet
   * is held, not refused: the env says whether the harness reaches its models
   * through the Model Router, the defaults the api-server publishes carry the
   * model a run of each kind takes, and the model catalog grows as the agent's
   * providers list, so a model may still arrive — a fresh catalog is empty at
   * boot, and a provider the api-server grants on hello or on a CurveBender
   * Try now reaches the runtime after the frame did. The wait is bounded
   * by the harness's own warm start, and a frame is decided on what is known
   * when it passes, which is still the refusal when nothing lists a model.
   * The bound belongs to the frames held when the wait started: a change that
   * re-routes them keeps its deadline, and only an empty hold starts a new
   * one, so a catalog that keeps changing cannot keep a frame waiting forever.
   */
  const heldForModel: { real: ClientChannel; data: string }[] = [];
  const modelWaitChecks = new Set<() => void>();
  let modelWaitTimer: ReturnType<typeof setTimeout> | null = null;
  let modelWaitOver = false;

  function firstStateSettled(): boolean {
    if (deps.envReady !== undefined && !deps.envReady()) return false;
    if (deps.sessionDefaults === undefined) return true;
    return deps.sessionDefaults.get()?.chat != null;
  }

  function startModelWait(): void {
    modelWaitTimer ??= setTimeout(() => {
      modelWaitOver = true;
      modelWaitTimer = null;
      for (const check of [...modelWaitChecks]) check();
      modelWaitChecks.clear();
      releaseHeldForModel();
    }, deps.envWaitMs ?? DEFAULT_MODEL_WAIT_MS);
    modelWaitTimer.unref?.();
  }

  function holdForModel(real: ClientChannel, data: string): boolean {
    if (modelWaitOver) return false;
    if (firstStateSettled() && deps.automaticModel === undefined) return false;
    heldForModel.push({ real, data });
    startModelWait();
    return true;
  }

  function releaseHeldForModel(): void {
    for (const held of heldForModel.splice(0))
      if (attachments.has(held.real)) route(held.real, held.data);
    if (heldForModel.length > 0 || modelWaitChecks.size > 0) return;
    if (modelWaitTimer) {
      clearTimeout(modelWaitTimer);
      modelWaitTimer = null;
    }
    modelWaitOver = false;
  }

  function releaseOnChange(): void {
    releaseHeldForModel();
    for (const check of [...modelWaitChecks]) check();
  }

  type ModelState =
    | { kind: "ready" }
    | {
        kind: "listing";
        failed: { displayName: string; failure: ListingFailure };
      }
    | { kind: "missing" };

  /**
   * UNIT_BOUNDARY_DESCRIPTION: the model a frame or a run will actually use,
   * taken the same way for both: the Session's followed default when a prompt
   * or a rewrite that submits takes one, else its own choice, else a model the
   * catalog offers. A caller judges the choice it gets back, never the one it
   * had, so a preflight and its prompt cannot decide on different models.
   */
  function settleModel(
    sessionId: string,
    opts: { follow: boolean; freeze: boolean },
  ): SessionChoice {
    if (opts.follow) followDefault(sessionId);
    let choice = sessionChoice(sessionId, opts.freeze);
    if (!unresolved(choice)) return choice;
    const entry = deps.sessionMetadata.get(sessionId);
    const resolved = resolvedModel(
      entry?.meta.type,
      choice,
      entry?.meta.followsAfter,
    );
    if (resolved !== null) takeModel(sessionId, choice, resolved);
    choice = sessionChoice(sessionId, opts.freeze);
    return choice;
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: the one judgement of a settled model, shared by
   * a prompt and a run: the provider whose failed listing leaves it unrunnable
   * is named, a harness no provider names a model for is missing, and anything
   * else runs.
   */
  function modelState(choice: SessionChoice): ModelState {
    const failed = listingFailed(choice);
    if (failed !== null) return { kind: "listing", failed };
    return unresolved(choice) ? { kind: "missing" } : { kind: "ready" };
  }

  function isSessionRunning(sessionId: string): boolean {
    return (
      leaseOfSession(sessionId)?.runtime.isSessionRunning(sessionId) ?? false
    );
  }

  function markTurnFailed(sessionId: string): void {
    const runtime = leaseOfSession(sessionId)?.runtime;
    if (runtime === undefined) deps.sessionMetadata.markFailed(sessionId);
    else runtime.markTurnFailed(sessionId);
  }

  function route(real: ClientChannel, data: string): void {
    const attachment = attachments.get(real);
    if (!attachment) return;
    const frame = parseFrame(data) as
      (JsonRpcFrame & Record<string, unknown>) | null;
    if (!frame) {
      deps.log("dropped an unparsable client frame");
      return;
    }
    if (isResponse(frame) && typeof frame.id === "string") {
      const asked = askedBy(frame.id);
      if (asked === "unknown") return;
      if (asked) {
        channelOn(real, asked.lease).deliver(
          JSON.stringify({ ...frame, id: asked.id }),
        );
        return;
      }
    }
    const method = typeof frame.method === "string" ? frame.method : "";
    const params = isNonNullObject(frame.params) ? frame.params : undefined;

    if (method === "initialize") {
      attachment.initialize = params ?? {};
      if (isRequest(frame))
        reply(real, frame.id, {
          protocolVersion: 1,
          ...(deps.initializeFor(deps.defaultHarness) ?? {
            agentCapabilities: {},
            authMethods: [],
          }),
          _meta: {
            platform: {
              [RUN_ENDED_CAPABILITY]: true,
              [SERVES_STEERING_CAPABILITY]: true,
            },
          },
        });
      return;
    }

    if (method === PIN_MODEL_METHOD && isRequest(frame)) {
      pinModel(real, frame.id, params);
      return;
    }

    if (method === CONFIGURE_SESSION_METHOD && isRequest(frame)) {
      configure(real, frame.id, params);
      return;
    }

    if (method === "session/new") {
      const requested = platformChoice(frame);
      if (requested.invalidSettings) {
        refuse(real, frame.id, {
          code: -32602,
          message: SETTINGS_SHAPE_MESSAGE,
        });
        return;
      }
      let choice: SessionChoice = {
        harness: requested.harness ?? deps.defaultHarness,
        model: requested.model ?? null,
        ...(requested.settings && { settings: requested.settings }),
      };
      let follows: SessionDefaultKind | undefined;
      const invalid =
        choice.settings &&
        deps.settingsError?.(choice.harness, choice.settings, choice.model);
      if (invalid) {
        refuse(real, frame.id, { code: -32602, message: invalid });
        return;
      }
      if (!deps.harnessKnown(choice.harness)) {
        refuse(real, frame.id, {
          code: -32602,
          message: `This agent does not carry the ${choice.harness} harness`,
        });
        return;
      }
      if (unresolved(choice)) {
        const resolved = resolvedModel(typeOf(frame), choice);
        if (resolved === null) {
          const failed = listingFailed(choice);
          if (failed !== null) {
            if (keyPending(failed) && holdForModel(real, data)) return;
            deps.retrySoon?.();
            refuse(real, frame.id, providerListingFailed(failed));
            return;
          }
          if (holdForModel(real, data)) return;
          refuse(real, frame.id, noModel());
          return;
        }
        choice = {
          ...choice,
          model: resolved.model,
          ...(resolved.settings && { settings: resolved.settings }),
        };
        follows = resolved.follows;
      }
      const v = channelOn(real, leaseFor(leasePairOf(choice)));
      v.used = true;
      v.deliver(JSON.stringify(withPlatformChoice(frame, choice, follows)));
      return;
    }

    const sessionId =
      typeof params?.sessionId === "string" && params.sessionId !== ""
        ? params.sessionId
        : null;
    if (sessionId === null) {
      if (method === "session/list" && isRequest(frame)) {
        const harness = platformChoice(frame).harness;
        if (harness === undefined || !deps.harnessKnown(harness)) {
          reply(real, frame.id, deps.listSessions(isSessionRunning));
          return;
        }
        const v = channelOn(
          real,
          leaseFor(leasePairOf({ harness, model: null })),
        );
        v.used = true;
        v.deliver(data);
        return;
      }
      /**
       * UNIT_BOUNDARY_DESCRIPTION: an image's own protocol over the ACP
       * socket (the e2e mock agent's control calls) names no session, and
       * only the default harness's lease can answer it.
       */
      if (!deps.harnessKnown(deps.defaultHarness)) {
        if (isRequest(frame))
          refuse(real, frame.id, {
            code: -32601,
            message: `${method} names no session; no harness process answers it`,
          });
        return;
      }
      const v = channelOn(
        real,
        leaseFor(leasePairOf({ harness: deps.defaultHarness, model: null })),
      );
      v.used = true;
      v.deliver(data);
      return;
    }
    const steerId =
      method === STEER_METHOD ? platformOf(frame)?.promptId : null;
    if (
      isRequest(frame) &&
      typeof steerId === "string" &&
      deps.servedSteers?.replyKnown(sessionId, steerId, {
        channel: real,
        id: frame.id,
      })
    )
      return;
    if (
      method === STEER_METHOD &&
      isRequest(frame) &&
      !(leaseOfSession(sessionId)?.runtime.hasSessionWork(sessionId) ?? false)
    ) {
      deps.log(
        `steer ${String(steerId)} for ${sessionId} not taken: noRunningTurn, no process runs the session`,
      );
      reply(real, frame.id, {
        outcome: "promptRequired",
        reason: "noRunningTurn",
      });
      return;
    }
    /**
     * UNIT_BOUNDARY_DESCRIPTION: a prompt, or a rewrite that submits the
     * message it replaces, is what a turn runs on, so it is what waits for a
     * model; a rewrite that only cuts a conversation back takes nothing back
     * but the history, and runs on no model at all.
     */
    const submits = method === "session/prompt" || submitsPrompt(frame);
    let choice = namesModel(method)
      ? settleModel(sessionId, { follow: submits, freeze: true })
      : sessionChoice(sessionId, true);
    if (!deps.harnessKnown(choice.harness)) {
      if (isRequest(frame))
        refuse(real, frame.id, {
          code: -32602,
          message: `This agent does not carry the ${choice.harness} harness this session runs on`,
        });
      return;
    }
    if (submits) {
      const state = modelState(choice);
      if (state.kind === "listing") {
        if (keyPending(state.failed) && holdForModel(real, data)) return;
        refuseListing(
          real,
          frame,
          sessionId,
          state.failed,
          method === "session/prompt",
        );
        return;
      }
      if (state.kind === "missing") {
        if (holdForModel(real, data)) return;
        if (method === "session/prompt") markTurnFailed(sessionId);
        if (isRequest(frame)) {
          refuse(real, frame.id, noModel());
          return;
        }
        deps.log(`dropped a prompt for ${sessionId}: the session has no model`);
        return;
      }
    }
    const lease = leaseFor(leasePairOf(choice));
    const v = channelOn(real, lease);
    v.used = true;
    if (movedSessions.delete(sessionId))
      lease.runtime.markSessionCold(sessionId);
    v.deliver(
      method === "session/resume" ? JSON.stringify(withoutChoice(frame)) : data,
    );
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a session on the default of its kind takes
   * that default's model and settings before each turn, so a changed default
   * reaches it from its next turn. A default on another harness is not
   * applied, since a session keeps its harness; the session stays on the last
   * values it took and follows again once the default is back on its harness.
   * A change that moves the session to another process waits while its turn
   * runs. Only the metadata changes here: the prompt that follows sends the
   * session's settings to the harness, after loading the session again when
   * the harness closed it. A session with no model on a harness that needs
   * one has no pick to keep, so it takes its kind's default once, following
   * or not, rather than be refused while the agent has a model to run on.
   */
  function followDefault(sessionId: string): void {
    const entry = deps.sessionMetadata.get(sessionId);
    if (!entry) return;
    const kind =
      entry.meta.follows ??
      (missesModel(sessionChoice(sessionId, false))
        ? defaultKindOfType(entry.meta.type)
        : null);
    if (!kind) return;
    const after = entry.meta.followsAfter;
    if (after !== undefined && (deps.sessionDefaults?.revision() ?? 0) <= after)
      return;
    const target = deps.sessionDefaults?.get()?.[kind];
    if (!target || target.model === null) return;
    const choice = sessionChoice(sessionId, false);
    if (target.harness !== choice.harness) return;
    const model = canonicalModel(target.model);
    const settings = target.settings ?? {};
    if (model === choice.model && sameSettings(settings, choice.settings ?? {}))
      return;
    const { model: _model, settings: _settings, ...meta } = entry.meta;
    applyChoiceUpdate({
      sessionId,
      choice,
      next: { ...choice, model, settings },
      from: leaseOfSession(sessionId),
      meta: {
        ...meta,
        model,
        ...(Object.keys(settings).length > 0 && { settings }),
      },
    });
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: sessions from before the agent held its
   * defaults carry no follow marker, and nobody can tell whether their pair
   * was picked or taken from a default. So a session whose harness, model and
   * settings all equal its kind's default follows that default, and every
   * other one keeps its own choice. A session whose kind has no default yet,
   * as on a first hello before the old default is converted, waits unmarked
   * for a delivery that carries one.
   */
  function convertSessions(defaults: SessionDefaultsEventPayload): void {
    for (const [sessionId, entry] of Object.entries(
      deps.sessionMetadata.all(),
    )) {
      if (entry.meta.follows !== undefined) continue;
      const kind = defaultKindOfType(entry.meta.type);
      const target = kind ? defaults[kind] : null;
      if (kind && (!target || target.model === null)) continue;
      const choice = sessionChoice(sessionId, false);
      const matches =
        !!target &&
        target.model !== null &&
        target.harness === choice.harness &&
        canonicalModel(target.model) === choice.model &&
        sameSettings(target.settings ?? {}, choice.settings ?? {});
      deps.sessionMetadata.set(sessionId, {
        ...entry.meta,
        follows: matches ? kind : null,
      });
    }
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a caller that just saved this session's pair
   * as the default asks it to follow from the next delivery, since the
   * defaults the runtime holds are still the old ones and would move the
   * session off the pair it was set from.
   */
  function followsParam(
    params: Record<string, unknown> | undefined,
  ):
    | { follows: SessionDefaultKind | null; followsAfter: number | undefined }
    | undefined {
    if (!params || !("follows" in params)) return undefined;
    const parsed = sessionDefaultKind.nullable().safeParse(params.follows);
    if (!parsed.success) return undefined;
    return {
      follows: parsed.data,
      followsAfter:
        parsed.data !== null && params.afterNextDefaults === true
          ? (deps.sessionDefaults?.revision() ?? 0)
          : undefined,
    };
  }

  function refusedSetting(
    real: ClientChannel,
    id: unknown,
    params: Record<string, unknown> | undefined,
    meta: PlatformSessionMeta,
  ): boolean {
    if (takesSender(meta, stampedSenderOf(params, "sender"))) return false;
    deps.log(
      `refused a settings change of ${String(params?.sessionId)}: only the owner of a page's conversation changes it`,
    );
    refuse(real, id, PAGE_CONVERSATION_WRITE_REFUSED);
    return true;
  }

  function pinModel(
    real: ClientChannel,
    id: unknown,
    params: Record<string, unknown> | undefined,
  ): void {
    const sessionId =
      typeof params?.sessionId === "string" ? params.sessionId : "";
    const model =
      typeof params?.model === "string" && params.model !== ""
        ? canonicalModel(params.model)
        : null;
    const entry = deps.sessionMetadata.get(sessionId);
    if (!entry) {
      refuse(real, id, { code: -32602, message: "Unknown session" });
      return;
    }
    if (refusedSetting(real, id, params, entry.meta)) return;
    const revoked = revokedAlias(model);
    if (revoked !== null) {
      refuse(real, id, providerRemoved(revoked, revoked));
      return;
    }
    const choice = sessionChoice(sessionId, true);
    const { model: _previous, settings: previous, ...meta } = entry.meta;
    const settings = Object.fromEntries(
      Object.entries(previous ?? {}).filter(
        ([key, value]) =>
          isPlatformSubagentSetting(key) ||
          !deps.settingsError?.(choice.harness, { [key]: value }, model),
      ),
    );
    const from = leases.get(keyOf(leasePairOf(choice)));
    if (
      !applyChoiceUpdate({
        sessionId,
        choice,
        next: { ...choice, model, settings },
        from,
        meta: {
          ...meta,
          ...(model !== null && { model }),
          ...(Object.keys(settings).length > 0 && { settings }),
          ...followsParam(params),
        },
        syncSettings: () =>
          leaseOfSession(sessionId)?.runtime.syncSessionSettings(sessionId),
      })
    ) {
      refuse(real, id, {
        code: -32000,
        message: "This model can be picked once the current turn ends",
      });
      return;
    }
    reply(real, id, { model });
  }

  function moveSession(sessionId: string, from: Lease | undefined): void {
    movedSessions.add(sessionId);
    if (
      !from ||
      from.key === keyOf(leasePairOf(sessionChoice(sessionId, false)))
    )
      return;
    from.runtime.releaseSession(sessionId);
    if ((deps.queues?.entries(sessionId).length ?? 0) === 0) return;
    const to = leaseFor(leasePairOf(sessionChoice(sessionId, false)));
    for (const entry of deps.queues?.entries(sessionId) ?? []) {
      const real = entry.origin as ClientChannel | undefined;
      if (real && attachments.has(real) && real.isOpen()) channelOn(real, to);
    }
    movedSessions.delete(sessionId);
    to.runtime.markSessionCold(sessionId);
    to.runtime.resumeQueue(sessionId);
  }

  function configure(
    real: ClientChannel,
    id: unknown,
    params: Record<string, unknown> | undefined,
  ): void {
    const sessionId =
      typeof params?.sessionId === "string" ? params.sessionId : "";
    const entry = deps.sessionMetadata.get(sessionId);
    if (!entry) {
      refuse(real, id, { code: -32602, message: "Unknown session" });
      return;
    }
    if (refusedSetting(real, id, params, entry.meta)) return;
    const changes = isNonNullObject(params?.settings) ? params.settings : {};
    const merged: Record<string, unknown> = { ...entry.meta.settings };
    for (const [key, value] of Object.entries(changes))
      if (isUnset(value)) delete merged[key];
      else merged[key] = value;
    const parsed = sessionSettingsSchema.safeParse(merged);
    const choice = sessionChoice(sessionId, true);
    const invalid = parsed.success
      ? deps.settingsError?.(choice.harness, parsed.data, choice.model)
      : SETTINGS_SHAPE_MESSAGE;
    if (invalid || !parsed.success) {
      refuse(real, id, { code: -32602, message: invalid });
      return;
    }
    const from = leases.get(keyOf(leasePairOf(choice)));
    const { settings: _previous, ...meta } = entry.meta;
    if (
      !applyChoiceUpdate({
        sessionId,
        choice,
        next: { ...choice, settings: parsed.data },
        from,
        meta: {
          ...meta,
          ...(Object.keys(parsed.data).length > 0 && { settings: parsed.data }),
          ...followsParam(params),
        },
        syncSettings: () => from?.runtime.syncSessionSettings(sessionId),
      })
    ) {
      refuse(real, id, {
        code: -32000,
        message: "This setting can change once the current turn ends",
      });
      return;
    }
    reply(real, id, { settings: parsed.data });
  }

  function idleOut(): void {
    const now = Date.now();
    for (const lease of [...leases.values()]) {
      if (lease.runtime.holdsSessions()) {
        lease.idleSince = null;
        continue;
      }
      lease.idleSince ??= now;
      if (now - lease.idleSince < leaseIdleMs) continue;
      deps.log(
        `lease ${lease.key} held no session for a while; shutting it down`,
      );
      drop(lease);
      lease.runtime.shutdown("lease");
    }
  }

  const idleTimer = setInterval(
    idleOut,
    deps.idleCheckMs ?? DEFAULT_IDLE_CHECK_MS,
  );
  idleTimer.unref?.();

  function leaseOfSession(sessionId: string): Lease | undefined {
    const running = [...leases.values()].find((l) =>
      l.runtime.isSessionRunning(sessionId),
    );
    return (
      running ?? leases.get(keyOf(leasePairOf(sessionChoice(sessionId, false))))
    );
  }

  return {
    attach(real, opts) {
      attachments.set(real, {
        viewer: opts?.viewer !== false,
        marksSeen: opts?.marksSeen !== false,
        initialize: undefined,
      });
      real.onMessage((data) => route(real, data));
      real.onClose(() => {
        attachments.delete(real);
        for (const lease of leases.values()) {
          const v = lease.channels.get(real);
          if (!v) continue;
          lease.channels.delete(real);
          v.fireClose();
        }
      });
    },

    prestart() {
      leaseFor({ harness: deps.defaultHarness }).runtime.prestart();
    },

    status() {
      const all = [...leases.values()].map((l) => l.runtime.status());
      const keptProcesses = deps.keepPolicy.keptProcessCount();
      const openLinks = deps.keepPolicy.openLinkCount();
      return {
        idle:
          keptProcesses === 0 && openLinks === 0 && all.every((s) => s.idle),
        backgroundWork: deps.backgroundWork.held(),
        keptProcesses,
        openLinks,
      };
    },

    isSessionRunning,

    hasSessionWork(sessionId) {
      return (
        leaseOfSession(sessionId)?.runtime.hasSessionWork(sessionId) ?? false
      );
    },

    markTurnFailed,

    sessionChoice: (sessionId) => sessionChoice(sessionId, false),
    modelMissing: (sessionId) => missesModel(sessionChoice(sessionId, false)),

    modelReady(sessionId) {
      if (deps.sessionMetadata.get(sessionId) === undefined)
        return Promise.resolve(false);
      /**
       * UNIT_BOUNDARY_DESCRIPTION: a run is decided on the same settled model
       * its prompt will run on, so a default that arrives while it waits — or
       * a provider that answers a failed listing — can never pass the
       * preflight and then be refused behind the run's back.
       */
      const decide = (): { ready: boolean; refusal?: object } => {
        const state = modelState(
          settleModel(sessionId, { follow: true, freeze: false }),
        );
        if (state.kind !== "listing") return { ready: state.kind === "ready" };
        return keyPending(state.failed) && !modelWaitOver
          ? { ready: false }
          : { ready: false, refusal: providerListingFailed(state.failed) };
      };
      const decided = decide();
      if (decided.refusal !== undefined) {
        deps.retrySoon?.();
        return Promise.reject(decided.refusal);
      }
      if (decided.ready) return Promise.resolve(true);
      if (modelWaitOver) return Promise.resolve(false);
      return new Promise<boolean>((resolve, reject) => {
        const check = (): void => {
          const now = decide();
          if (now.refusal !== undefined) {
            modelWaitChecks.delete(check);
            deps.retrySoon?.();
            reject(now.refusal);
            return;
          }
          if (now.ready) {
            modelWaitChecks.delete(check);
            resolve(true);
            return;
          }
          if (!modelWaitOver) return;
          modelWaitChecks.delete(check);
          resolve(false);
        };
        modelWaitChecks.add(check);
        startModelWait();
      });
    },

    receiveDefaults(defaults) {
      if (!deps.sessionDefaults) return;
      deps.sessionDefaults.set(defaults);
      convertSessions(defaults);
      if (firstStateSettled()) releaseOnChange();
    },

    defaults: () => deps.sessionDefaults?.get() ?? null,

    sessionFrames(sessionId) {
      return (
        leaseOfSession(sessionId)?.runtime.sessionFrames(sessionId) ?? {
          frames: [],
          truncated: false,
          partial: false,
        }
      );
    },

    resetSession(sessionId) {
      leaseOfSession(sessionId)?.runtime.resetSession(sessionId);
    },

    markSessionCold(sessionId) {
      leaseOfSession(sessionId)?.runtime.markSessionCold(sessionId);
    },

    releaseSession(sessionId) {
      leaseOfSession(sessionId)?.runtime.releaseSession(sessionId);
    },

    resumeQueue(sessionId) {
      leaseOfSession(sessionId)?.runtime.resumeQueue(sessionId);
    },

    syncSessionSettings(sessionId) {
      leaseOfSession(sessionId)?.runtime.syncSessionSettings(sessionId);
    },

    holdsSessions() {
      return [...leases.values()].some((l) => l.runtime.holdsSessions());
    },

    engagedChannelsFor(sessionId) {
      return [...leases.values()].flatMap((l) =>
        l.runtime.engagedChannelsFor(sessionId),
      );
    },

    holdsSession(sessionId) {
      return [...leases.values()].some((l) =>
        l.runtime.holdsSession(sessionId),
      );
    },

    refreshEnv(opts) {
      for (const lease of leases.values()) lease.runtime.refreshEnv(opts);
    },

    applyEnvChange(change) {
      for (const lease of [...leases.values()]) {
        const hits = [
          change.base,
          ...change.providers,
          change.harnesses.find((h) => h.id === lease.pair.harness),
        ].filter((hit) => hit != null);
        if (hits.length === 0) continue;
        lease.runtime.refreshEnv({
          force: hits.some((hit) => hit.namesChanged),
        });
      }
      if (firstStateSettled()) releaseOnChange();
    },

    recycleForConfig() {
      for (const lease of leases.values()) lease.runtime.recycleForConfig();
    },

    recycleHarness(harness) {
      for (const lease of leases.values())
        if (lease.pair.harness === harness) lease.runtime.recycleForConfig();
    },

    leases() {
      return [...leases.values()].map((l) => l.pair);
    },

    harnesses() {
      return [...leases.values()].flatMap((l) => l.runtime.harnesses());
    },

    pendingRestart() {
      const pending = [...leases.values()]
        .map((l) => l.runtime.pendingRestart())
        .filter((p) => p !== null);
      if (pending.length === 0) return null;
      const oldest = pending.reduce((a, b) => (b.since < a.since ? b : a));
      return {
        ...oldest,
        blockingTasks: pending.reduce((n, p) => n + p.blockingTasks, 0),
        stops: {
          tasks: pending.reduce((n, p) => n + p.stops.tasks, 0),
          turns: pending.reduce((n, p) => n + p.stops.turns, 0),
        },
      };
    },

    applyPendingRestart() {
      let applied = false;
      for (const lease of [...leases.values()])
        if (lease.runtime.applyPendingRestart()) applied = true;
      return applied;
    },

    onPendingRestartChange(cb) {
      pendingRestartListeners.push(cb);
    },

    shutdown() {
      clearInterval(idleTimer);
      if (modelWaitTimer) clearTimeout(modelWaitTimer);
      modelWaitTimer = null;
      modelWaitOver = true;
      for (const check of [...modelWaitChecks]) check();
      modelWaitChecks.clear();
      catalogChange?.();
      for (const lease of leases.values()) lease.runtime.shutdown("process");
      leases.clear();
    },
  };
}

function sameSettings(
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>,
): boolean {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k])
  );
}

function defaultKindOfType(
  type: string | undefined,
): SessionDefaultKind | null {
  const parsed = sessionTypeSchema.safeParse(type ?? "regular");
  if (!parsed.success) return null;
  return match(parsed.data)
    .with("regular", "cli_run", () => "chat" as const)
    .with(
      "channel_slack",
      "channel_telegram",
      "artifact",
      "page_conversation",
      () => "channel" as const,
    )
    .with("schedule_cron", "schedule_once", () => "scheduled" as const)
    .with("invocation", () => null)
    .exhaustive();
}

const SETTINGS_SHAPE_MESSAGE =
  "Session settings must map setting ids to values";

const aliasOf = (model: string | null | undefined): string | undefined =>
  model == null ? undefined : parseQualifiedModel(model)?.alias;

function typeOf(frame: unknown): string | undefined {
  const type = platformOf(frame)?.type;
  return typeof type === "string" ? type : undefined;
}

/** UNIT_BOUNDARY_DESCRIPTION: a rewrite submits the message that replaces the one it cuts, and runs it as a turn; without a prompt it only cuts the conversation back, which needs no model. */
const submitsPrompt = (
  frame: JsonRpcFrame & Record<string, unknown>,
): boolean =>
  frame.method === REWRITE_FROM_METHOD &&
  isNonNullObject(frame.params) &&
  frame.params.prompt !== undefined;

const namesModel = (method: string): boolean =>
  method === "session/prompt" ||
  method === REWRITE_FROM_METHOD ||
  method === "session/load" ||
  method === "session/resume" ||
  method.startsWith("session/set_");

const isUnset = (value: unknown): boolean => value === "" || value === null;

function withoutUnset(
  settings: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(settings).filter(([, value]) => !isUnset(value)),
  );
}

function platformChoice(
  frame: unknown,
): Partial<SessionChoice> & { invalidSettings?: true } {
  const platform = platformOf(frame);
  const text = (key: string): string | undefined => {
    const v = platform?.[key];
    return typeof v === "string" && v !== "" ? v : undefined;
  };
  const harness = text("harness");
  const model = text("model");
  const raw = platform?.settings;
  const settings = isNonNullObject(raw)
    ? sessionSettingsSchema.safeParse(withoutUnset(raw))
    : undefined;
  return {
    ...(harness !== undefined && { harness }),
    ...(model !== undefined && { model: canonicalModel(model) }),
    ...(settings?.success && { settings: settings.data }),
    ...(settings?.success === false && { invalidSettings: true }),
  };
}

function withPlatformChoice(
  frame: Record<string, unknown>,
  choice: SessionChoice,
  follows?: SessionDefaultKind,
): object {
  return withPlatform(frame, (platform) => {
    const { provider: _provider, settings: _settings, ...rest } = platform;
    return {
      ...rest,
      harness: choice.harness,
      ...(choice.model !== null && { model: choice.model }),
      ...(choice.settings && { settings: choice.settings }),
      ...(follows !== undefined && rest.follows === undefined && { follows }),
    };
  });
}

function withoutChoice(frame: Record<string, unknown>): object {
  if (platformOf(frame) === null) return frame;
  return withPlatform(
    frame,
    ({ harness: _h, provider: _p, model: _m, settings: _s, ...platform }) =>
      platform,
  );
}
