import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { Readable } from "node:stream";
import {
  parseQualifiedModel,
  PLATFORM_REFUSAL_HEADER,
  type ProviderAlias,
} from "api-server-api";
import type {
  CatalogEntry,
  CatalogProvider,
  ModelDialect,
} from "../../model-catalog/index.js";
import type { ModelRouterBinding } from "../../runtime-channel/manifest.js";
import type { RuntimeEnvState } from "../../runtime-channel/infrastructure/env-state-store.js";
import { ANTHROPIC_OAUTH_TEMPLATE } from "../../model-catalog/index.js";
import { anthropicBetaFor } from "../domain/anthropic-beta.js";
import {
  BEDROCK_TEMPLATE,
  bedrockModelCallOf,
  bedrockRootOf,
  bedrockRouteOf,
  converseUsageOfBody,
  createBedrockUsageScanner,
  type BedrockRoute,
} from "../domain/bedrock.js";
import { bobSecurityStandIn } from "../domain/bob-security.js";
import { bobGatewayPath, classify } from "../domain/classify.js";
import { processClassifierName } from "../domain/harness-env.js";
import {
  isAuxiliaryCall,
  isSideCall,
  requestClassOf,
  SESSION_HEADER,
  type SessionHandle,
} from "../domain/session-of.js";
import {
  refusesThinking,
  verifiesThinking,
  withoutEarlierThinking,
} from "../domain/replay.js";
import {
  resolveTarget,
  type ResolveOutcome,
} from "../domain/resolve-target.js";
import {
  classifierModelOnSessionProvider,
  tierModelOnSessionProvider,
} from "../domain/tier-slots.js";
import { withSubagentEffort } from "../domain/subagent-effort.js";
import { upstreamUrl, upstreamWireOf } from "../domain/upstream.js";
import { explainUpstreamError } from "../domain/upstream-error.js";
import {
  imageNote,
  refusesImages,
  withoutImages,
} from "../domain/image-blocks.js";
import { createSseModelRewrite, rewriteBody } from "../domain/model-rewrite.js";
import {
  createUsageScanner,
  traceOf,
  usageOfBody,
  type ModelUsage,
  type UncountedReason,
} from "../domain/usage.js";

export const MODEL_ROUTER_DEFAULT_PORT = 24180;
export const HARNESS_HEADER = "x-platform-harness";
export const CALL_HEADER = "x-platform-call";

export interface ModelCallRecord {
  callId: string;
  connectionId: string;
  alias: ProviderAlias;
  upstreamId: string;
  requestedModel: string;
  dialect: ModelDialect;
  harness: string;
  session: string | null;
  requestClass: string | null;
  stream: boolean;
  status: number;
  startedAt: string;
  durationMs: number;
  usage: ModelUsage | null;
  uncounted: UncountedReason | null;
  requestId: string | null;
  trace: { traceId: string; spanId: string } | null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: model is null on the harness's default, when the
 * body's own model stands; the subagent model is set on its own so such a
 * session can still send its subagents elsewhere.
 */
export interface SessionModelChoice {
  model: string | null;
  subagentModel?: string | null;
  subagentEffort?: string | null;
}

export type { SessionHandle } from "../domain/session-of.js";

export interface RouterExtension {
  name: string;
  handle(ctx: {
    req: IncomingMessage;
    res: ServerResponse;
    path: string;
    harness: string;
  }): boolean | Promise<boolean>;
}

export interface ModelRouterDeps {
  catalog: { providers(): CatalogProvider[] };
  envState: () => RuntimeEnvState;
  harnesses: Readonly<Record<string, ModelRouterBinding | undefined>>;
  defaultHarness: string;
  sessionOf?: (
    req: IncomingMessage,
    body: Record<string, unknown>,
    harness: string,
  ) => SessionHandle | null;
  bookedSessionOf?: (call: {
    req: IncomingMessage;
    harness: string;
    routed: string | null;
  }) => Promise<string | null>;
  sessionModelOf?: (sessionId: string) => SessionModelChoice | null;
  prepareBody?: (
    body: Record<string, unknown>,
    target: { entry: CatalogEntry; dialect: ModelDialect; stream: boolean },
  ) => Record<string, unknown>;
  extensions?: readonly RouterExtension[];
  onCall?: (record: ModelCallRecord) => void;
  onCallStarted?: (session: string | null) => void;
  onCallEnded?: (session: string | null, answered: boolean) => void;
  onRefused?: (refusal: ModelRefusal) => void;
  fetchImpl?: typeof globalThis.fetch;
  port?: number;
  log: (msg: string) => void;
}

export interface ModelRefusal {
  session: string | null;
  status: number;
  text: string;
  permanent: boolean;
}

export interface ModelRouter {
  readonly port: number;
  readonly baseUrl: string;
  setSessionModel(sessionId: string, choice: SessionModelChoice): void;
  clearSessionModel(sessionId: string): void;
  listen(): Promise<void>;
  close(): Promise<void>;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the request headers that never go upstream, the
 * hop-by-hop set plus the client's own credential and the platform's stamps,
 * and the reply headers that never come back, since the router re-frames the
 * body; one list for the model calls and the Bob gateway pass-through alike.
 */
export const REQ_DROP = new Set([
  "host",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
  "accept-encoding",
  "authorization",
  "x-api-key",
  HARNESS_HEADER,
  SESSION_HEADER,
  CALL_HEADER,
]);
export const RES_DROP = new Set([
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
]);

/**
 * UNIT_BOUNDARY_DESCRIPTION: provider errors a retry cannot change. The
 * harnesses' client SDKs retry them for a minute or more unless told not to,
 * so the router adds `x-should-retry: false` where the provider set none.
 */
const PERMANENT_STATUSES = new Set([400, 401, 403, 404, 422]);
const FOREIGN_THINKING_SESSIONS = 1000;

/**
 * UNIT_BOUNDARY_DESCRIPTION: a stamp the gateway's meter accepts: at most 128
 * characters of printable ASCII. A Claude Code `user_id` can hold any text,
 * and a header value fetch refuses would fail the call, so such a session
 * goes unstamped.
 */
const STAMP_VALUE = /^[\x20-\x7e]{1,128}$/;

function errorBody(dialect: ModelDialect | null, message: string): string {
  return dialect === "anthropic-messages"
    ? JSON.stringify({
        type: "error",
        error: { type: "invalid_request_error", message },
      })
    : JSON.stringify({
        error: { message, type: "invalid_request_error", code: null },
      });
}

function reply(
  res: ServerResponse,
  status: number,
  dialect: ModelDialect | null,
  message: string,
): void {
  res
    .writeHead(status, { "content-type": "application/json" })
    .end(errorBody(dialect, `model-router: ${message}`));
}

export const keepHeaders = (
  entries: Iterable<[string, string | string[] | undefined]>,
  drop: Set<string>,
): Record<string, string> =>
  Object.fromEntries(
    [...entries].filter(
      (pair): pair is [string, string] =>
        !drop.has(pair[0]) && typeof pair[1] === "string",
    ),
  );
const keep = keepHeaders;

/**
 * UNIT_BOUNDARY_DESCRIPTION: the Model Router, the loopback listener every
 * harness process points its one base URL at. It resolves each call's model
 * to a catalog entry and forwards the call to that provider Connection's host
 * with the Connection's credential placeholder, which Envoy swaps for the
 * key; the client's own credential never leaves the pod. No retries, since
 * a second model call is a second bill, but two: a model that refuses a call
 * for its images gets it once more with each image as a text note, and the
 * router keeps the model as text-only, so later calls go without them from
 * the start; and a Claude model that refuses a call for a thinking block
 * another model wrote gets it once more without the earlier thinking, and the
 * router keeps how long that Session's history was, so its later calls leave
 * the thinking out of that part from the start and keep it in the rest. The
 * length only grows: a shorter call of the same Session, such as a side call
 * or a compacted history, never lowers it, since a lost length costs a
 * refused call and the prompt cache of everything after it.
 */
export function createModelRouter(deps: ModelRouterDeps): ModelRouter {
  const doFetch = deps.fetchImpl ?? globalThis.fetch;
  const wantPort = deps.port ?? MODEL_ROUTER_DEFAULT_PORT;
  let port = wantPort;
  const sessionModels = new Map<string, SessionModelChoice>();
  const textOnlyModels = new Set<string>();
  const foreignThinking = new Map<string, number>();
  const choiceOf = (sessionId: string): SessionModelChoice | null =>
    sessionModels.get(sessionId) ?? deps.sessionModelOf?.(sessionId) ?? null;

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a subagent's call runs on the session's
   * subagent model whatever it asked for, since the harness gives it the
   * session's model or a built-in name. A harness that cannot switch its own
   * model per session (modelFromSession), a tier alias, or a bare name on a
   * bareNamesFromSession harness gets the session's model, which would
   * otherwise resolve on whatever provider lists that name. On a claudeTiers
   * harness a side call, one Claude Code classes as auxiliary or a
   * subagent's, for a tier slot of another provider, or one its own provider
   * no longer lists, runs on the session provider's model of that tier; a
   * main-conversation turn is never moved, since it names the model the
   * session was given. The auto-mode classifier's own call, one Claude Code
   * classes as auxiliary and stamps with no subagent id, is recognized by the
   * exact name the process's classifier variable holds and runs on the session
   * provider's preferred classifier instead of a tier; it passes through when
   * the session runs on a provider whose own service answers the check. A
   * subagent's or a workflow agent's call that names the same model is work
   * and keeps the tier rule.
   */
  const modelFor = (
    requested: string,
    binding: ModelRouterBinding | undefined,
    handle: SessionHandle | null,
    side: boolean,
    auxiliary: boolean,
    harness: string,
  ): string => {
    if (!handle) return requested;
    const choice = choiceOf(handle.parentSessionId ?? handle.sessionId);
    if (handle.parentSessionId && choice?.subagentModel)
      return choice.subagentModel;
    const tier =
      binding?.tierAliases?.includes(requested) === true ||
      (binding?.bareNamesFromSession === true &&
        parseQualifiedModel(requested) === null);
    if (!choice?.model) return requested;
    if (binding?.modelFromSession || tier) return choice.model;
    if (!binding?.claudeTiers || !side) return requested;
    const providers = deps.catalog.providers();
    const classifier = auxiliary
      ? classifierModelOnSessionProvider({
          requested,
          sessionModel: choice.model,
          subagentModel: choice.subagentModel,
          harness,
          binding,
          providers,
          processClassifier: processClassifierName({
            harness,
            binding,
            providers,
          }),
        })
      : null;
    if (classifier) return classifier;
    return (
      tierModelOnSessionProvider({
        requested,
        sessionModel: choice.model,
        harness,
        binding,
        providers,
      }) ?? requested
    );
  };

  const handleModel = async (
    req: IncomingMessage,
    res: ServerResponse,
    dialect: ModelDialect,
    path: string,
    search: string,
    harness: string,
    billed: boolean,
  ): Promise<void> => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks);
    let body: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(raw.toString("utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw new Error("not an object");
      body = parsed as Record<string, unknown>;
    } catch {
      return reply(res, 400, dialect, "request body is not a JSON object");
    }
    if (typeof body.model !== "string" || !body.model)
      return reply(res, 400, dialect, "request names no model");
    const handle = deps.sessionOf?.(req, body, harness) ?? null;
    const session = handle
      ? (handle.parentSessionId ?? handle.sessionId)
      : null;
    const booked = deps.bookedSessionOf
      ? await deps.bookedSessionOf({ req, harness, routed: session })
      : session;
    const binding = deps.harnesses[harness];
    const providers = deps.catalog.providers();
    const sessionModel = session ? (choiceOf(session)?.model ?? null) : null;
    const resolve = (model: string): ResolveOutcome =>
      resolveTarget({
        model,
        dialect,
        harness: binding,
        harnessName: harness,
        providers,
        sessionModel,
      });
    const requested = modelFor(
      body.model,
      binding,
      handle,
      isSideCall(req),
      isAuxiliaryCall(req),
      harness,
    );
    const direct = resolve(requested);
    const standIn = direct.ok
      ? null
      : bobSecurityStandIn({ binding, model: requested, providers });
    const target = direct.ok || standIn === null ? direct : resolve(standIn);
    if (!target.ok) {
      deps.onRefused?.({
        session,
        status: target.status,
        text: target.reason,
        permanent: true,
      });
      return reply(res, target.status, dialect, target.reason);
    }
    const { entry, publicName } = target;
    const layer = deps
      .envState()
      .providers.find((l) => l.id === entry.connectionId);
    const wire = layer ? upstreamWireOf(entry.template, layer.env) : null;
    if (!wire) {
      const text = `provider '${entry.alias}' has no endpoint in this machine's env`;
      deps.onRefused?.({ session, status: 503, text, permanent: false });
      return reply(res, 503, dialect, text);
    }
    const stream = body.stream === true;
    const subagentEffort = handle?.parentSessionId
      ? choiceOf(handle.parentSessionId)?.subagentEffort
      : null;
    const asked = subagentEffort
      ? withSubagentEffort(body, dialect, subagentEffort)
      : body;
    const prepared =
      deps.prepareBody?.(asked, { entry, dialect, stream }) ?? asked;
    const modelKey = `${entry.connectionId}/${entry.upstreamId}`;
    const imageless = (): Record<string, unknown> | null =>
      withoutImages(prepared, dialect, imageNote(entry.upstreamId));
    const known = textOnlyModels.has(modelKey) ? imageless() : null;
    const checksThinking = verifiesThinking({
      dialect,
      upstreamId: entry.upstreamId,
    });
    const thinkingKey = handle?.sessionId ?? null;
    const imagesFitted = known ?? prepared;
    const historyLength = Array.isArray(imagesFitted.messages)
      ? imagesFitted.messages.length
      : 0;
    const foreignUpTo =
      checksThinking && thinkingKey !== null
        ? (foreignThinking.get(thinkingKey) ?? 0)
        : 0;
    let sent =
      (foreignUpTo > 0
        ? withoutEarlierThinking(imagesFitted, foreignUpTo)
        : null) ?? imagesFitted;
    const outgoing = () =>
      Buffer.from(JSON.stringify({ ...sent, model: entry.upstreamId }));
    const headers: Record<string, string> = {
      ...keep(Object.entries(req.headers), REQ_DROP),
      "content-type": "application/json",
    };
    if (wire.credential)
      headers[wire.credential.header] = wire.credential.value;
    if (STAMP_VALUE.test(harness)) headers[HARNESS_HEADER] = harness;
    if (booked && STAMP_VALUE.test(booked)) headers[SESSION_HEADER] = booked;
    let callId = randomUUID();
    headers[CALL_HEADER] = callId;
    const beta = anthropicBetaFor(
      headers["anthropic-beta"],
      entry.template === ANTHROPIC_OAUTH_TEMPLATE,
    );
    if (beta) headers["anthropic-beta"] = beta;
    else delete headers["anthropic-beta"];

    const ac = new AbortController();
    const startedAt = new Date();
    const trace = traceOf(req.headers.traceparent);
    let recorded = false;
    let upstreamHeaders: Headers | null = null;
    const report = (status: number, usage: ModelUsage | null): void => {
      if (!billed) return;
      const uncounted: UncountedReason | null =
        usage === null
          ? status >= 400 && status !== 499
            ? "error"
            : "no-usage-event"
          : null;
      deps.onCall?.({
        callId,
        connectionId: entry.connectionId,
        alias: entry.alias,
        upstreamId: entry.upstreamId,
        requestedModel: body.model as string,
        dialect,
        harness,
        session: booked,
        requestClass: requestClassOf(req),
        stream,
        status,
        startedAt: startedAt.toISOString(),
        durationMs: Date.now() - startedAt.getTime(),
        usage,
        uncounted,
        requestId:
          upstreamHeaders?.get("request-id") ??
          upstreamHeaders?.get("x-request-id") ??
          null,
        trace,
      });
    };
    const record = (status: number, usage: ModelUsage | null): void => {
      if (recorded) return;
      recorded = true;
      deps.onCallEnded?.(session, status < 400);
      report(status, usage);
    };
    let streamed: { usage(): ModelUsage | null; completed(): boolean } | null =
      null;
    let upstreamStatus = 499;
    let upstreamBroke = false;
    const brokeUpstream = (err: Error): void => {
      if (ac.signal.aborted || upstreamBroke) return;
      upstreamBroke = true;
      const cause = err.cause instanceof Error ? `: ${err.cause.message}` : "";
      deps.log(
        `[model-router] ${harness} ${entry.alias}/${entry.upstreamId} (${dialect}): upstream stream broke (${err.message}${cause})`,
      );
    };
    res.on("close", () => {
      if (res.writableEnded) return;
      ac.abort();
      if (streamed?.completed()) record(upstreamStatus, streamed.usage());
      else record(upstreamBroke ? 502 : 499, null);
    });
    const onceSent = (fn: () => void): void => {
      res.on("finish", fn);
      res.on("close", fn);
    };

    deps.onCallStarted?.(session);
    if (res.destroyed) return record(499, null);
    const send = (): Promise<Response> =>
      doFetch(upstreamUrl(wire, dialect, path, search), {
        method: "POST",
        headers,
        body: outgoing(),
        signal: ac.signal,
      });
    let upstream: Response;
    let refusalText: string | null = null;
    try {
      upstream = await send();
      if (
        upstream.status >= 400 &&
        !upstream.headers.has(PLATFORM_REFUSAL_HEADER)
      ) {
        refusalText = await upstream.text().catch(() => "");
        const imagesOut =
          known === null && refusesImages(refusalText) ? imageless() : null;
        const history = historyLength;
        const thinkingOut =
          imagesOut === null && checksThinking && refusesThinking(refusalText)
            ? withoutEarlierThinking(imagesFitted, history)
            : null;
        const retry = imagesOut ?? thinkingOut;
        if (retry) {
          if (imagesOut) textOnlyModels.add(modelKey);
          else if (thinkingKey !== null) {
            const upTo = Math.max(history, foreignUpTo);
            foreignThinking.delete(thinkingKey);
            foreignThinking.set(thinkingKey, upTo);
            if (foreignThinking.size > FOREIGN_THINKING_SESSIONS)
              for (const oldest of foreignThinking.keys()) {
                foreignThinking.delete(oldest);
                break;
              }
          }
          deps.log(
            `[model-router] ${harness} ${entry.alias}/${entry.upstreamId} (${dialect}) → ${upstream.status}: ${imagesOut ? "the model takes no images, sent again without them" : "the history holds thinking another model wrote, sent again without the earlier thinking"}`,
          );
          upstreamHeaders = upstream.headers;
          report(upstream.status, null);
          sent = retry;
          callId = randomUUID();
          headers[CALL_HEADER] = callId;
          refusalText = null;
          upstream = await send();
        }
      }
    } catch (err) {
      if (ac.signal.aborted) return record(499, null);
      const reason =
        (err as { cause?: Error }).cause?.message ?? (err as Error).message;
      deps.log(
        `[model-router] ${entry.alias}/${entry.upstreamId}: upstream unreachable (${reason})`,
      );
      record(502, null);
      return reply(res, 502, dialect, `upstream unreachable: ${reason}`);
    }
    upstreamHeaders = upstream.headers;
    const resHeaders = {
      ...keep([...upstream.headers], RES_DROP),
      [CALL_HEADER]: callId,
    };
    const contentType = upstream.headers.get("content-type") ?? "";
    const isSse = contentType.includes("text/event-stream");
    if (upstream.status >= 400) {
      const text = refusalText ?? (await upstream.text().catch(() => ""));
      deps.log(
        `[model-router] ${harness} ${entry.alias}/${entry.upstreamId} (${dialect}) → ${upstream.status}: ${text.replace(/\s+/g, " ").slice(0, 400)}`,
      );
      deps.onRefused?.({
        session,
        status: upstream.status,
        text,
        permanent: PERMANENT_STATUSES.has(upstream.status),
      });
      if (upstream.headers.has(PLATFORM_REFUSAL_HEADER)) {
        res.writeHead(upstream.status, resHeaders);
        onceSent(() => record(upstream.status, null));
        res.end(text);
        return;
      }
      const explained = explainUpstreamError({
        status: upstream.status,
        text,
        dialect,
        harness,
        provider:
          deps.catalog
            .providers()
            .find((p) => p.connectionId === entry.connectionId)?.displayName ??
          entry.alias,
        upstreamId: entry.upstreamId,
      });
      res.writeHead(upstream.status, {
        ...resHeaders,
        "content-type": "application/json",
        ...(PERMANENT_STATUSES.has(upstream.status) &&
          !upstream.headers.has("x-should-retry") && {
            "x-should-retry": "false",
          }),
      });
      onceSent(() => record(upstream.status, null));
      res.end(explained);
      return;
    }
    res.writeHead(upstream.status, resHeaders);
    if (!upstream.body) {
      onceSent(() => record(upstream.status, null));
      res.end();
      return;
    }
    if (isSse) {
      const scanner = createUsageScanner(dialect);
      streamed = scanner;
      upstreamStatus = upstream.status;
      onceSent(() => record(upstream.status, scanner.usage()));
      const source = Readable.fromWeb(upstream.body as never);
      source.on("error", (err: Error) => {
        brokeUpstream(err);
        res.destroy();
      });
      source
        .pipe(scanner)
        .pipe(createSseModelRewrite(dialect, publicName))
        .pipe(res);
      return;
    }
    let text: string;
    try {
      text = await upstream.text();
    } catch (err) {
      brokeUpstream(err as Error);
      res.destroy();
      return;
    }
    onceSent(() => record(upstream.status, usageOfBody(dialect, text)));
    res.end(
      upstream.ok && contentType.includes("json")
        ? rewriteBody(dialect, text, publicName)
        : text,
    );
  };

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a call of a harness process on a Bedrock
   * Connection, passed on unchanged to the Connection's region with its key
   * placeholder, which the gateway swaps: Bedrock speaks its own paths and
   * streams AWS event-stream frames, so nothing is resolved or rewritten. The
   * router adds what it adds to every call, the Session it books the call to
   * and its call id, and reports a model call's usage read from the passing
   * stream or body.
   */
  const handleBedrock = async (
    req: IncomingMessage,
    res: ServerResponse,
    route: BedrockRoute,
    search: string,
    harness: string,
  ): Promise<void> => {
    const layer = deps
      .envState()
      .providers.find(
        (l) => l.id === route.connectionId && l.template === BEDROCK_TEMPLATE,
      );
    const call = bedrockModelCallOf(route.path);
    const root = layer
      ? bedrockRootOf(layer.env, route.path.startsWith("/model/"))
      : null;
    if (!layer || !root)
      return reply(
        res,
        404,
        null,
        `no Bedrock Connection ${route.connectionId} in this machine's env`,
      );
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks);
    let body: Record<string, unknown> = {};
    if (call) {
      try {
        const parsed: unknown = JSON.parse(raw.toString("utf8"));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
          body = parsed as Record<string, unknown>;
      } catch {
        body = {};
      }
    }
    const handle = call ? (deps.sessionOf?.(req, body, harness) ?? null) : null;
    const session = handle
      ? (handle.parentSessionId ?? handle.sessionId)
      : null;
    const booked =
      call && deps.bookedSessionOf
        ? await deps.bookedSessionOf({ req, harness, routed: session })
        : session;
    const headers: Record<string, string> = keep(
      Object.entries(req.headers),
      REQ_DROP,
    );
    const token = layer.env.AWS_BEARER_TOKEN_BEDROCK;
    if (token) headers.authorization = `Bearer ${token}`;
    if (STAMP_VALUE.test(harness)) headers[HARNESS_HEADER] = harness;
    if (booked && STAMP_VALUE.test(booked)) headers[SESSION_HEADER] = booked;
    const callId = randomUUID();
    headers[CALL_HEADER] = callId;

    const ac = new AbortController();
    const startedAt = new Date();
    const trace = traceOf(req.headers.traceparent);
    let recorded = false;
    let upstreamHeaders: Headers | null = null;
    const record = (status: number, usage: ModelUsage | null): void => {
      if (recorded || !call) return;
      recorded = true;
      deps.onCallEnded?.(session, status < 400);
      deps.onCall?.({
        callId,
        connectionId: layer.id,
        alias: BEDROCK_TEMPLATE,
        upstreamId: call.modelId,
        requestedModel: call.modelId,
        dialect: "anthropic-messages",
        harness,
        session: booked,
        requestClass: requestClassOf(req),
        stream: route.path.endsWith("stream"),
        status,
        startedAt: startedAt.toISOString(),
        durationMs: Date.now() - startedAt.getTime(),
        usage,
        uncounted:
          usage === null
            ? status >= 400 && status !== 499
              ? "error"
              : "no-usage-event"
            : null,
        requestId:
          upstreamHeaders?.get("x-amzn-requestid") ??
          upstreamHeaders?.get("x-amzn-request-id") ??
          null,
        trace,
      });
    };
    let streamed: { usage(): ModelUsage | null; completed(): boolean } | null =
      null;
    res.on("close", () => {
      if (res.writableEnded) return;
      ac.abort();
      record(streamed?.completed() ? 200 : 499, streamed?.usage() ?? null);
    });
    if (call) deps.onCallStarted?.(session);
    let upstream: Response;
    try {
      upstream = await doFetch(`${root}${route.path}${search}`, {
        method: req.method ?? "POST",
        headers,
        ...(req.method !== "GET" && req.method !== "HEAD" && { body: raw }),
        signal: ac.signal,
      });
    } catch (err) {
      if (ac.signal.aborted) return record(499, null);
      const reason =
        (err as { cause?: Error }).cause?.message ?? (err as Error).message;
      deps.log(`[model-router] bedrock ${route.path}: unreachable (${reason})`);
      record(502, null);
      return reply(res, 502, null, `upstream unreachable: ${reason}`);
    }
    upstreamHeaders = upstream.headers;
    const resHeaders = keep([...upstream.headers], RES_DROP);
    const eventStream = (upstream.headers.get("content-type") ?? "").includes(
      "vnd.amazon.eventstream",
    );
    if (upstream.ok && upstream.body && eventStream && call) {
      const scanner = createBedrockUsageScanner(call.messages);
      streamed = scanner;
      res.writeHead(upstream.status, resHeaders);
      res.on("finish", () => record(upstream.status, scanner.usage()));
      const source = Readable.fromWeb(upstream.body as never);
      source.on("error", () => res.destroy());
      source.pipe(scanner).pipe(res);
      return;
    }
    if (upstream.ok && upstream.body && eventStream) {
      res.writeHead(upstream.status, resHeaders);
      res.on("finish", () => record(upstream.status, null));
      Readable.fromWeb(upstream.body as never).pipe(res);
      return;
    }
    const text = await upstream.text().catch(() => "");
    if (upstream.status >= 400)
      deps.log(
        `[model-router] bedrock ${route.path} → ${upstream.status}: ${text.replace(/\s+/g, " ").slice(0, 400)}`,
      );
    res.writeHead(upstream.status, resHeaders);
    res.on("finish", () =>
      record(
        upstream.status,
        !upstream.ok || !call
          ? null
          : call.messages
            ? usageOfBody("anthropic-messages", text)
            : converseUsageOfBody(text),
      ),
    );
    res.end(text);
  };

  const bobHarness = Object.entries(deps.harnesses).find(
    ([, binding]) => binding?.bobGateway,
  )?.[0];
  /* UNIT_BOUNDARY_DESCRIPTION: a path no route and no extension serves is logged once per method and path, so the log names what a harness relies on without a retry loop filling it; the oldest entry leaves when the set is full, so a path carrying an id per call cannot grow it without bound. */
  const loggedUnrouted = new Set<string>();
  const LOGGED_UNROUTED_MAX = 200;
  /* UNIT_BOUNDARY_DESCRIPTION: Pi names itself on its Bedrock calls and Claude Code does not, so an unnamed call is from the harness that runs Bedrock on names of its own. */
  const bedrockHarness =
    Object.entries(deps.harnesses).find(
      ([, binding]) =>
        binding?.native?.templates.includes(BEDROCK_TEMPLATE) &&
        binding.native.models !== "listed",
    )?.[0] ?? deps.defaultHarness;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const bedrock = bedrockRouteOf(url.pathname);
    const harness =
      (req.headers[HARNESS_HEADER] as string | undefined)?.trim() ||
      (bobHarness && bobGatewayPath(url.pathname) ? bobHarness : null) ||
      deps.defaultHarness;
    const route = classify(req.method ?? "GET", url.pathname);
    void (async () => {
      if (bedrock) {
        await handleBedrock(
          req,
          res,
          bedrock,
          url.search,
          (req.headers[HARNESS_HEADER] as string | undefined)?.trim() ||
            bedrockHarness,
        );
        return;
      }
      if (route.kind === "model") {
        await handleModel(
          req,
          res,
          route.dialect,
          route.path,
          url.search,
          harness,
          route.billed,
        );
        return;
      }
      if (req.method === "HEAD" && route.path === "/api/hello") {
        res.writeHead(200).end();
        return;
      }
      for (const ext of deps.extensions ?? []) {
        if (await ext.handle({ req, res, path: route.path, harness })) return;
      }
      const unrouted = `${req.method ?? "GET"} ${route.path}`;
      if (!loggedUnrouted.has(unrouted)) {
        if (loggedUnrouted.size >= LOGGED_UNROUTED_MAX)
          loggedUnrouted.delete(loggedUnrouted.values().next().value!);
        loggedUnrouted.add(unrouted);
        deps.log(
          `[model-router] ${harness}: no route for ${unrouted}, answered 404 (logged once per path)`,
        );
      }
      reply(res, 404, null, `no route for ${unrouted}`);
    })().catch((err: Error) => {
      deps.log(
        `[model-router] ${req.method ?? ""} ${url.pathname}: ${err.message}`,
      );
      if (!res.headersSent) reply(res, 500, null, err.message);
      else res.destroy();
    });
  });

  return {
    get port() {
      return port;
    },
    get baseUrl() {
      return `http://127.0.0.1:${port}`;
    },
    setSessionModel: (sessionId, choice) => {
      sessionModels.set(sessionId, choice);
    },
    clearSessionModel: (sessionId) => {
      sessionModels.delete(sessionId);
    },
    async listen() {
      server.listen(wantPort, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (address && typeof address === "object") port = address.port;
      deps.log(`[model-router] listening on 127.0.0.1:${port}`);
    },
    async close() {
      if (!server.listening) return;
      server.close();
      server.closeAllConnections();
      await once(server, "close");
    },
  };
}
