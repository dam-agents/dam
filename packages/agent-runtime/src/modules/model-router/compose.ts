import type { IncomingMessage } from "node:http";
import type { SpendCallCost } from "api-server-api";
import { EnvHttpProxyAgent, fetch as undiciFetch } from "undici";
import type { ModelCatalog } from "../model-catalog/index.js";
import type { ModelRouterBinding } from "../runtime-channel/manifest.js";
import type { RuntimeEnvState } from "../runtime-channel/infrastructure/env-state-store.js";
import {
  applyReplayRules,
  dropUnsupportedReasoning,
  ensureStreamUsage,
  fitOutputBudget,
  floorOutputBudget,
} from "./domain/replay.js";
import {
  openingCallSessionOf,
  sessionOf,
  sessionOfRunningTurn,
  sessionStampOf,
  subagentSessionOf,
} from "./domain/session-of.js";
import type { CallerSessionLookup } from "./infrastructure/caller-session.js";
import { createBobGatewayPassthrough } from "./services/bob-gateway.js";
import { createCallCostsEndpoint } from "./services/call-costs-endpoint.js";
import { createCatalogEndpoints } from "./services/catalog-endpoints.js";
import { unboundHarnessModels } from "./domain/unbound-harness-models.js";
import {
  createModelRouter,
  type ModelCallRecord,
  type ModelRefusal,
  type ModelRouter,
  type SessionModelChoice,
} from "./services/model-router.js";

export interface ComposeModelRouterOpts {
  catalog: Pick<ModelCatalog, "providers" | "forHarness">;
  envState: () => RuntimeEnvState;
  leaseEnv: (harness: string) => Record<string, string>;
  harnesses: Readonly<Record<string, ModelRouterBinding | undefined>>;
  defaultHarness: string;
  sessionModelOf?: (sessionId: string) => SessionModelChoice | null;
  isSession?: (sessionId: string) => boolean;
  terminalSessionOf?: (harnessSessionId: string) => string | undefined;
  runningSessionsOf?: (harness: string) => string[];
  callCosts?: (routerCallIds: string[]) => Promise<SpendCallCost[]>;
  callerSessions?: CallerSessionLookup;
  turnStartedAt?: (sessionId: string) => number | null;
  onCall?: (record: ModelCallRecord) => void;
  onCallStarted?: (session: string | null) => void;
  onCallEnded?: (session: string | null, answered: boolean) => void;
  onRefused?: (refusal: ModelRefusal) => void;
  fetchImpl?: typeof globalThis.fetch;
  port?: number;
  log: (msg: string) => void;
}

const UPSTREAM_IDLE_MS = 10 * 60_000;

/**
 * UNIT_BOUNDARY_DESCRIPTION: the fetch of every upstream call the router
 * makes. Node's own fetch ends a call that sends no headers, or no part of
 * its body, for 300 seconds, which cut model calls that had not answered
 * yet; this one waits 10 minutes, as long as Claude Code and the provider
 * SDKs wait themselves. Like Node's own fetch, it reaches the provider
 * through the agent's gateway named in HTTPS_PROXY.
 */
const upstreamFetch = (): typeof globalThis.fetch => {
  const dispatcher = new EnvHttpProxyAgent({
    headersTimeout: UPSTREAM_IDLE_MS,
    bodyTimeout: UPSTREAM_IDLE_MS,
  });
  const send = (
    input: Parameters<typeof undiciFetch>[0],
    init?: Parameters<typeof undiciFetch>[1],
  ) => undiciFetch(input, { ...init, dispatcher });
  return send as unknown as typeof globalThis.fetch;
};

export function composeModelRouter(opts: ComposeModelRouterOpts): ModelRouter {
  const fetchImpl = opts.fetchImpl ?? upstreamFetch();
  const bound = (harness: string): boolean =>
    Object.hasOwn(opts.harnesses, harness) && !!opts.harnesses[harness];
  /**
   * UNIT_BOUNDARY_DESCRIPTION: a Codex or Bob terminal runs under the
   * harness's own id, so an id that is no Session of the runtime is looked up
   * in the terminal pins. A Codex terminal also stamps the platform's id
   * itself, which covers a thread with no pin, such as its title thread; with
   * neither the harness's id stands.
   */
  const platformSessionOf = (id: string, stamp: string | null): string =>
    !opts.isSession || opts.isSession(id)
      ? id
      : (opts.terminalSessionOf?.(id) ?? stamp ?? id);
  const knownSessionOf = (id: string): string | null =>
    !opts.isSession || opts.isSession(id)
      ? id
      : (opts.terminalSessionOf?.(id) ?? null);
  const lastMarkedAt = new Map<string, number>();
  const openedAt = new Map<string, number>();
  const guessed = new WeakSet<IncomingMessage>();
  const openingCallOf = (harness: string): string | null => {
    if (!opts.harnesses[harness]?.unmarkedOpeningCall) return null;
    const opened = openingCallSessionOf(
      (opts.runningSessionsOf?.(harness) ?? []).flatMap((sessionId) => {
        const startedAt = opts.turnStartedAt?.(sessionId) ?? null;
        return startedAt === null
          ? []
          : [
              {
                sessionId,
                startedAt,
                lastMarkedAt: lastMarkedAt.get(sessionId) ?? null,
                openedAt: openedAt.get(sessionId) ?? null,
              },
            ];
      }),
    );
    if (opened !== null) openedAt.set(opened, Date.now());
    return opened;
  };
  /**
   * UNIT_BOUNDARY_DESCRIPTION: the Session a call's spend is booked to, which
   * only stamps the call and its record and never picks its model. A call
   * whose own marker names a Session books there. A call with no marker, one
   * routed by the running-turn guess, or one carrying the id of a run that is
   * no Session, such as `claude -p` or an SDK script started from a
   * Session's shell, books to the Session its process inherited. An unmarked
   * call of a harness whose opening call carries no marker books to the
   * running turn still waiting for its first call. Anything else stays as it
   * was routed.
   */
  const bookedSessionOf = async (call: {
    req: IncomingMessage;
    harness: string;
    routed: string | null;
  }): Promise<string | null> => {
    const { routed } = call;
    if (
      routed !== null &&
      knownSessionOf(routed) === routed &&
      !guessed.has(call.req)
    ) {
      lastMarkedAt.set(routed, Date.now());
      return routed;
    }
    const inherited = opts.callerSessions
      ? await opts.callerSessions.sessionOf(call.req.socket, knownSessionOf)
      : null;
    return (
      inherited ??
      (call.routed === null ? openingCallOf(call.harness) : null) ??
      call.routed
    );
  };
  return createModelRouter({
    catalog: opts.catalog,
    envState: opts.envState,
    harnesses: opts.harnesses,
    defaultHarness: opts.defaultHarness,
    sessionOf: (req, body, harness) => {
      const marked = sessionOf(req, body);
      const found =
        marked ??
        sessionOfRunningTurn(
          opts.harnesses[harness],
          opts.runningSessionsOf?.(harness) ?? [],
        );
      if (!found) return null;
      if (!marked) guessed.add(req);
      const stamp = sessionStampOf(req);
      const parent = subagentSessionOf(
        found,
        (id) => !opts.isSession || opts.isSession(id),
      );
      return parent !== undefined
        ? {
            sessionId: found.sessionId,
            parentSessionId: platformSessionOf(parent, stamp),
          }
        : { sessionId: platformSessionOf(found.sessionId, stamp) };
    },
    bookedSessionOf,
    ...(opts.sessionModelOf && { sessionModelOf: opts.sessionModelOf }),
    prepareBody: (body, { entry, dialect }) =>
      ensureStreamUsage(
        dropUnsupportedReasoning(
          fitOutputBudget(
            floorOutputBudget(
              applyReplayRules(body, {
                dialect,
                alias: entry.alias,
                upstreamId: entry.upstreamId,
              }),
              { dialect, upstreamId: entry.upstreamId },
            ),
            {
              dialect,
              alias: entry.alias,
              maxOutputTokens: entry.metadata.maxOutputTokens,
            },
          ),
          {
            dialect,
            reasoning: entry.metadata.reasoning,
            template: entry.template,
            upstreamId: entry.upstreamId,
          },
        ),
        dialect,
      ),
    extensions: [
      createCatalogEndpoints({
        ...opts.catalog,
        forHarness: (harness) =>
          bound(harness)
            ? opts.catalog.forHarness(harness)
            : unboundHarnessModels(opts.catalog.providers()),
        ordered: (harness) => !bound(harness),
      }),
      ...(opts.callCosts
        ? [createCallCostsEndpoint(opts.callCosts, opts.log)]
        : []),
      createBobGatewayPassthrough({
        envState: opts.envState,
        leaseEnv: opts.leaseEnv,
        harnesses: opts.harnesses,
        fetchImpl,
        log: opts.log,
      }),
    ],
    ...(opts.onCall && { onCall: opts.onCall }),
    ...(opts.onCallStarted && { onCallStarted: opts.onCallStarted }),
    ...(opts.onCallEnded && { onCallEnded: opts.onCallEnded }),
    ...(opts.onRefused && { onRefused: opts.onRefused }),
    fetchImpl,
    ...(opts.port !== undefined && { port: opts.port }),
    log: opts.log,
  });
}
