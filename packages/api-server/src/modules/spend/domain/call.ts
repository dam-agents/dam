import {
  callCostMicros,
  proxyCostMicros,
  type ProxyCostHeaders,
} from "./cost.js";
import { lookupPrice, type PriceBook, type PriceSource } from "./prices.js";
import { payingProvider, unitOf, type SpendUnit } from "./units.js";
import type { NormalizedUsage } from "./usage.js";
import { UNKNOWN_MODEL, type CallAmounts } from "./ledger.js";

export type ApiDialect =
  | "anthropic-messages"
  | "openai-chat"
  | "openai-responses"
  | "openai-embeddings"
  | "bedrock-invoke"
  | "bedrock-converse"
  /* UNIT_BOUNDARY_DESCRIPTION: a request on a paid provider's host whose path the gateway does not know. It is metered rather than passed as free: the record says so, and the check refuses it like any other call at a limit. */
  | "unrecognized";

export interface RawUsage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly cacheWrite5mTokens?: number;
  readonly cacheWrite1hTokens?: number;
  readonly cachedTokens?: number;
  readonly webSearchRequests?: number;
  readonly webSearchCalls?: number;
  readonly credits?: number;
  readonly serviceTier?: string;
  readonly speed?: string;
  readonly inferenceGeo?: string;
}

export interface CallRecord {
  readonly callId: string;
  readonly agentId: string;
  readonly payer: string;
  readonly connectionId: string | null;
  readonly providers: readonly string[];
  readonly sessionId: string | null;
  readonly harness: string | null;
  readonly routerCallId: string | null;
  readonly path: string;
  readonly dialect: ApiDialect;
  readonly model: string | null;
  readonly modelGroup: string | null;
  readonly replay: boolean;
  readonly usage: RawUsage;
  readonly status: number | null;
  readonly replyBytes: number | null;
  readonly complete: boolean;
  readonly proxyCost: ProxyCostHeaders;
  readonly final: boolean;
  readonly refusedByGate: boolean;
  readonly startedAt: Date;
  readonly durationMs: number;
}

export type EstimateReason =
  | "stream-cut"
  | "output-uncounted"
  | "providers-ambiguous"
  | "model-unpriced"
  | "usage-missing"
  | "cost-unknown"
  | "record-missing"
  | "awaiting-price";

export type CallMeasure =
  | { readonly kind: "forget" }
  | { readonly kind: "skip" }
  | {
      readonly kind: "measured";
      readonly provider: string;
      readonly unit: SpendUnit;
      readonly model: string;
      readonly priceSource: PriceSource;
      readonly priceModel: string;
      readonly needsReferenceCost: boolean;
      readonly estimateReasons: readonly EstimateReason[];
      readonly amounts: CallAmounts;
    };

const REPLY_BYTES_PER_TOKEN = 3;

export function measureCall(record: CallRecord, book: PriceBook): CallMeasure {
  if (record.refusedByGate) return { kind: "forget" };
  const reported = hasUsage(record.usage);
  if (!reported && !record.final) return { kind: "skip" };
  if (!reported && record.status !== null && !succeeded(record.status))
    return { kind: "forget" };

  const { provider, ambiguous } = payingProvider(record.providers);
  const usage = normalizeUsage(record.dialect, record.usage);
  const priceModel = record.modelGroup ?? record.model ?? "";
  if (record.replay)
    return {
      kind: "measured",
      provider,
      unit: unitOf(provider),
      model: record.model ?? UNKNOWN_MODEL,
      priceSource: "replay",
      priceModel,
      needsReferenceCost: false,
      estimateReasons: [],
      amounts: callAmounts(usage, 0, false, false, record.durationMs),
    };
  /* UNIT_BOUNDARY_DESCRIPTION: a reply the meter could not read as text is counted by its bytes only where those bytes are tokens of the answer. An unrecognized path is no such shape: its reply may be an image, audio or a vector, so its missing counts stay missing and its cost comes from an estimate. */
  const outputShort =
    record.final &&
    record.dialect !== "openai-embeddings" &&
    record.dialect !== "unrecognized" &&
    (!record.complete || record.usage.outputTokens === undefined);
  const metered: NormalizedUsage = outputShort
    ? {
        ...usage,
        outputTokens: Math.max(
          usage.outputTokens,
          Math.ceil((record.replyBytes ?? 0) / REPLY_BYTES_PER_TOKEN),
        ),
      }
    : usage;
  const price = lookupPrice(book, {
    provider,
    replyModel: record.model,
    pathModel: bedrockPathModel(record.path),
    modelGroup: record.modelGroup,
    replyCostMicros: proxyCostMicros(record.proxyCost),
    webSearches: metered.webSearches,
  });
  const awaiting = reported && price.source === "awaiting";
  const unanswered =
    record.final && !reported && record.status === null && !record.replyBytes;
  const cost = unanswered ? 0 : callCostMicros(price, metered);
  const needsReferenceCost =
    record.final && !unanswered && (cost === null || !reported);
  const estimateReasons = (
    [
      [outputShort && !record.complete, "stream-cut"],
      [outputShort && record.complete, "output-uncounted"],
      [ambiguous, "providers-ambiguous"],
      [awaiting, "awaiting-price"],
      [record.final && !reported, "usage-missing"],
      [record.final && reported && cost === null, "cost-unknown"],
    ] as const
  ).flatMap(([applies, reason]) => (applies ? [reason] : []));
  const estimated = estimateReasons.length > 0;
  return {
    kind: "measured",
    provider,
    unit: unitOf(provider),
    model: record.model ?? UNKNOWN_MODEL,
    priceSource:
      price.source === "awaiting" && !awaiting ? "estimate" : price.source,
    priceModel,
    needsReferenceCost,
    estimateReasons,
    amounts: callAmounts(
      metered,
      cost ?? 0,
      estimated,
      awaiting,
      record.durationMs,
    ),
  };
}

function callAmounts(
  usage: NormalizedUsage,
  costMicros: number,
  estimated: boolean,
  awaiting: boolean,
  durationMs: number,
): CallAmounts {
  return {
    costMicros,
    uncachedInputTokens: usage.uncachedInputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWrite5mTokens:
      usage.cacheWrite5mTokens + usage.cacheWriteUnsplitTokens,
    cacheWrite1hTokens: usage.cacheWrite1hTokens,
    webSearches: usage.webSearches,
    calls: 1,
    estimatedCalls: estimated ? 1 : 0,
    awaitingCalls: awaiting ? 1 : 0,
    durationMs,
  };
}

export function normalizeUsage(
  dialect: ApiDialect,
  raw: RawUsage,
): NormalizedUsage {
  const cacheRead = Math.max(raw.cacheReadTokens ?? 0, raw.cachedTokens ?? 0);
  const cacheWrite = raw.cacheWriteTokens ?? 0;
  const split5m = raw.cacheWrite5mTokens ?? 0;
  const split1h = raw.cacheWrite1hTokens ?? 0;
  const promptHoldsCache = dialect.startsWith("openai-");
  const input = raw.inputTokens ?? 0;
  return {
    uncachedInputTokens: promptHoldsCache
      ? Math.max(0, input - cacheRead - cacheWrite)
      : input,
    outputTokens: raw.outputTokens ?? 0,
    cacheReadTokens: cacheRead,
    cacheWrite5mTokens: split5m,
    cacheWrite1hTokens: split1h,
    cacheWriteUnsplitTokens: Math.max(0, cacheWrite - split5m - split1h),
    webSearches: Math.max(raw.webSearchRequests ?? 0, raw.webSearchCalls ?? 0),
    bobCredits: raw.credits ?? null,
    serviceTier: raw.serviceTier ?? null,
    speed: raw.speed ?? null,
    inferenceGeo: raw.inferenceGeo ?? null,
  };
}

function hasUsage(raw: RawUsage): boolean {
  return [
    raw.inputTokens,
    raw.outputTokens,
    raw.cacheReadTokens,
    raw.cacheWriteTokens,
    raw.cachedTokens,
    raw.credits,
  ].some((count) => count !== undefined);
}

function succeeded(status: number | null): boolean {
  return status !== null && status >= 200 && status < 300;
}

function bedrockPathModel(path: string): string | null {
  const id = /\/model\/([^/]+)\/(?:invoke|converse)/.exec(path)?.[1];
  if (!id) return null;
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}
