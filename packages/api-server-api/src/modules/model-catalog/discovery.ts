import type { HarnessConfigChoice } from "agent-runtime-api";
import { z } from "zod";

const modelListing = z.object({
  path: z.string().startsWith("/").optional(),
  shape: z
    .enum(["openai-models", "litellm-model-info", "bedrock-inference-profiles"])
    .optional(),
});

/**
 * UNIT_BOUNDARY_DESCRIPTION: where and how a provider lists its models. A
 * harness manifest may declare one; the built-in provider presets declare
 * theirs here. `urlEnv` names the variable that holds the endpoint, `tokenEnv`
 * the ones that may hold the credential, and `headers` and `credentialHeader`
 * how the credential is presented.
 */
export const modelDiscoverySpec = modelListing.extend({
  urlEnv: z.array(z.string().min(1)).nonempty(),
  tokenEnv: z.array(z.string().min(1)).optional(),
  credentialHeader: z.enum(["authorization", "x-api-key"]).optional(),
  credentialPrefix: z.string().min(1).optional(),
  headers: z.record(z.string().min(1), z.string()).optional(),
  redirectEnv: z.array(z.string().min(1)).optional(),
  pinEnv: z.array(z.string().min(1)).optional(),
  namePrefix: z.string().min(1).optional(),
  lowercaseNames: z.boolean().optional(),
  extendsCatalog: z.boolean().optional(),
  allModes: z.boolean().optional(),
  fallback: modelListing.optional(),
});
export type ModelDiscoverySpec = z.infer<typeof modelDiscoverySpec>;

export const modelDiscoverySources = z.union([
  modelDiscoverySpec,
  z.array(modelDiscoverySpec).nonempty(),
]);
export type ModelDiscoverySources = z.infer<typeof modelDiscoverySources>;

type ModelListShape = NonNullable<ModelDiscoverySpec["shape"]>;

export interface DiscoverySource {
  spec: ModelDiscoverySpec;
  via: string;
  base: string;
}

function credentialHeaders(
  spec: ModelDiscoverySpec,
  env: Record<string, string>,
): Record<string, string> {
  const token = spec.tokenEnv
    ?.map((name) => env[name]?.trim())
    .find((value) => !!value);
  const extra = spec.headers ?? {};
  if (!token) return extra;
  const bearer = `${spec.credentialPrefix ?? "Bearer "}${token}`;
  const credential: Record<string, string> =
    spec.credentialHeader === "x-api-key"
      ? { "x-api-key": token }
      : spec.credentialHeader === "authorization"
        ? { authorization: bearer }
        : { authorization: bearer, "x-api-key": token };
  return { ...extra, ...credential };
}

function discoverySources(
  sources: ModelDiscoverySources | undefined,
): readonly ModelDiscoverySpec[] {
  if (sources === undefined) return [];
  return Array.isArray(sources) ? sources : [sources];
}

export function selectDiscoverySource(
  sources: ModelDiscoverySources | undefined,
  env: Record<string, string>,
): DiscoverySource | null {
  for (const spec of discoverySources(sources)) {
    const via = spec.urlEnv.find((name) => !!env[name]?.trim());
    const base = via ? env[via]?.trim() : undefined;
    if (via && base) return { spec, via, base };
  }
  return null;
}

export interface DiscoveredModelInfo {
  contextWindow?: number;
  maxOutputTokens?: number;
  vision?: boolean;
  reasoning?: boolean;
  prices?: {
    inputPerToken: number;
    outputPerToken: number;
    cacheReadPerToken: number | null;
    cacheWritePerToken: number | null;
  };
  priceFields?: Record<string, unknown>;
}

export interface DiscoveredModel {
  id: string;
  name: string;
  info?: DiscoveredModelInfo;
  priceConflict?: boolean;
  vllmUpstream?: boolean;
}

export type ModelDiscoveryOutcome =
  | { status: "not-configured" }
  | {
      status: "observed";
      models: HarnessConfigChoice[];
      entries?: DiscoveredModel[];
      via: string;
    }
  | { status: "unavailable"; httpStatus?: number };

export type ModelDiscovery = (
  spec: ModelDiscoverySources | undefined,
  env: Record<string, string>,
) => Promise<ModelDiscoveryOutcome>;

const DISCOVERY_TIMEOUT_MS = 6_000;
const DISCOVERY_ATTEMPTS = 2;

const CONVERSATIONAL_MODES = new Set(["chat", "completion", "responses"]);

function discoveryUrl(listing: { path?: string }, base: string): string {
  const trimmed = base.replace(/\/+$/, "");
  if (listing.path) return `${trimmed}${listing.path}`;
  const root = /\/v\d+$/.test(trimmed) ? trimmed : `${trimmed}/v1`;
  return `${root}/models`;
}

function openAiModelId(entry: Record<string, unknown>): string | null {
  const { id } = entry;
  return typeof id === "string" && id.length > 0 ? id : null;
}

function liteLlmModelName(
  entry: Record<string, unknown>,
  allModes: boolean,
): string | null {
  const mode = (entry.model_info as Record<string, unknown> | null)?.mode;
  if (!allModes && typeof mode === "string" && !CONVERSATIONAL_MODES.has(mode))
    return null;
  const name = entry.model_name;
  return typeof name === "string" && name.length > 0 ? name : null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: whether a LiteLLM deployment names a vLLM
 * server as its upstream, which is what makes a model in-house: its
 * `litellm_params.model` carries the `hosted_vllm/` prefix, or its
 * `model_info.litellm_provider` is `hosted_vllm`. The served host is not
 * read, because the proxy's operators move models between hosts.
 */
function liteLlmVllmUpstream(entry: Record<string, unknown>): boolean {
  const params = entry.litellm_params as Record<string, unknown> | null;
  const info = entry.model_info as Record<string, unknown> | null;
  const model = params?.model;
  return (
    (typeof model === "string" && model.startsWith("hosted_vllm/")) ||
    info?.litellm_provider === "hosted_vllm"
  );
}

function activeInferenceProfileId(
  entry: Record<string, unknown>,
): string | null {
  if (entry.status !== "ACTIVE") return null;
  const id = entry.inferenceProfileId;
  return typeof id === "string" && id.length > 0 ? id : null;
}

const asNumber = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;
const asBoolean = (v: unknown): boolean | undefined =>
  typeof v === "boolean" ? v : undefined;

function liteLlmModelInfo(
  entry: Record<string, unknown>,
): DiscoveredModelInfo | undefined {
  const info = entry.model_info as Record<string, unknown> | null | undefined;
  if (!info || typeof info !== "object") return undefined;
  const input = asNumber(info.input_cost_per_token);
  const output = asNumber(info.output_cost_per_token);
  const out: DiscoveredModelInfo = {};
  const contextWindow = asNumber(info.max_input_tokens);
  if (contextWindow !== undefined) out.contextWindow = contextWindow;
  const maxOutputTokens =
    asNumber(info.max_output_tokens) ?? asNumber(info.max_tokens);
  if (maxOutputTokens !== undefined) out.maxOutputTokens = maxOutputTokens;
  const vision = asBoolean(info.supports_vision);
  if (vision !== undefined) out.vision = vision;
  const reasoning = asBoolean(info.supports_reasoning);
  if (reasoning !== undefined) out.reasoning = reasoning;
  if (
    typeof info.input_cost_per_token === "number" &&
    typeof info.output_cost_per_token === "number"
  ) {
    out.prices = {
      inputPerToken: input ?? 0,
      outputPerToken: output ?? 0,
      cacheReadPerToken: asNumber(info.cache_read_input_token_cost) ?? null,
      cacheWritePerToken:
        asNumber(info.cache_creation_input_token_cost) ?? null,
    };
  }
  const priceFields = Object.fromEntries(
    Object.entries(info).filter(
      ([key, value]) => PRICE_FIELD.test(key) && value !== null,
    ),
  );
  if (Object.keys(priceFields).length > 0) out.priceFields = priceFields;
  return Object.keys(out).length > 0 ? out : undefined;
}

const PRICE_FIELD =
  /cost|_above_|search|reasoning|uplift|free_requests|billing_unit/;

function pricedHigher(
  next: DiscoveredModelInfo | undefined,
  kept: DiscoveredModelInfo | undefined,
): boolean {
  const a = next?.prices;
  const b = kept?.prices;
  if (!a || !b) return !!a && !b;
  return (
    a.inputPerToken > b.inputPerToken ||
    (a.inputPerToken === b.inputPerToken && a.outputPerToken > b.outputPerToken)
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: vLLM's `/v1/models` names each model's context
 * window as `max_model_len`, which the OpenAI shape otherwise lacks.
 */
function openAiModelInfo(
  entry: Record<string, unknown>,
): DiscoveredModelInfo | undefined {
  const contextWindow = asNumber(entry.max_model_len);
  return contextWindow === undefined ? undefined : { contextWindow };
}
const listReaders: Record<
  ModelListShape,
  {
    listKey: string;
    id: (entry: Record<string, unknown>, allModes: boolean) => string | null;
    info?: (entry: Record<string, unknown>) => DiscoveredModelInfo | undefined;
    vllmUpstream?: (entry: Record<string, unknown>) => boolean;
  }
> = {
  "litellm-model-info": {
    listKey: "data",
    id: liteLlmModelName,
    info: liteLlmModelInfo,
    vllmUpstream: liteLlmVllmUpstream,
  },
  "openai-models": {
    listKey: "data",
    id: openAiModelId,
    info: openAiModelInfo,
  },
  "bedrock-inference-profiles": {
    listKey: "inferenceProfileSummaries",
    id: activeInferenceProfileId,
  },
};

function publishedName(spec: ModelDiscoverySpec, id: string): string {
  const name = spec.lowercaseNames ? id.toLowerCase() : id;
  const prefix = spec.namePrefix ?? "";
  return name.startsWith(prefix) ? name : prefix + name;
}

function modelIdOf(
  entry: unknown,
  shape: ModelListShape,
  allModes: boolean,
): string | null {
  if (entry === null || typeof entry !== "object") return null;
  const record = entry as Record<string, unknown>;
  const id = listReaders[shape].id(record, allModes);
  return id && (allModes || !/embed/i.test(id)) ? id : null;
}

class InvalidDiscoveryJson extends Error {}

export function createModelDiscovery(deps: {
  log: (msg: string) => void;
  fetchImpl?: (url: string | URL, init?: RequestInit) => Promise<Response>;
}): ModelDiscovery {
  const doFetch = deps.fetchImpl ?? globalThis.fetch;

  const list = async (
    url: string,
    shape: ModelListShape,
    spec: ModelDiscoverySpec,
    via: string,
    credentials: Record<string, string>,
  ): Promise<ModelDiscoveryOutcome | { refused: number }> => {
    for (let attempt = 1; attempt <= DISCOVERY_ATTEMPTS; attempt++) {
      const last = attempt === DISCOVERY_ATTEMPTS;
      try {
        const res = await doFetch(url, {
          headers: { accept: "application/json", ...credentials },
          signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
        });
        if (!res.ok) {
          deps.log(
            `[harness-config] model discovery ${via} → HTTP ${res.status}`,
          );
          return { refused: res.status };
        }
        const parsed = await res.json().catch(() => null);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new InvalidDiscoveryJson();
        }
        const body = parsed as Record<string, unknown>;
        const raw = body[listReaders[shape].listKey];
        const data = Array.isArray(raw) ? raw : null;
        if (!data) return { status: "unavailable" };
        const byId = new Map<string, DiscoveredModel>();
        const vllmById = new Map<string, boolean>();
        const readVllm = listReaders[shape].vllmUpstream;
        for (const m of data) {
          const id = modelIdOf(m, shape, spec.allModes ?? false);
          if (!id) continue;
          if (readVllm)
            vllmById.set(
              id,
              (vllmById.get(id) ?? true) &&
                readVllm(m as Record<string, unknown>),
            );
          const info = listReaders[shape].info?.(m as Record<string, unknown>);
          const kept = byId.get(id);
          if (kept) {
            kept.priceConflict = true;
            if (!pricedHigher(info, kept.info)) continue;
          }
          byId.set(id, {
            id,
            name: publishedName(spec, id),
            ...(info && { info }),
            ...(kept && { priceConflict: true }),
          });
        }
        for (const [id, vllm] of vllmById) byId.get(id)!.vllmUpstream = vllm;
        const entries = [...byId.values()].sort((a, b) =>
          a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
        );
        if (entries.length === 0) {
          deps.log(
            `[harness-config] model discovery ${via} → empty model list`,
          );
          return { status: "unavailable" };
        }
        return {
          status: "observed",
          models: entries.map((e) => ({ value: e.name, name: e.name })),
          entries,
          via,
        };
      } catch (err) {
        const reason =
          err instanceof Error && err.name === "TimeoutError"
            ? "timed out"
            : err instanceof InvalidDiscoveryJson
              ? "invalid JSON"
              : "request failed";
        deps.log(
          `[harness-config] model discovery failed for ${via}: ${reason}${last ? "" : " — retrying"}`,
        );
        if (last) return { status: "unavailable" };
      }
    }
    return { status: "unavailable" };
  };

  return async (sources, env) => {
    if (discoverySources(sources).length === 0) {
      return { status: "not-configured" };
    }
    const selected = selectDiscoverySource(sources, env);
    if (!selected) return { status: "not-configured" };
    const { spec, via, base } = selected;
    const credentials = credentialHeaders(spec, env);

    let httpStatus: number | undefined;
    for (const listing of spec.fallback ? [spec, spec.fallback] : [spec]) {
      const outcome = await list(
        discoveryUrl(listing, base),
        listing.shape ?? "openai-models",
        spec,
        via,
        credentials,
      );
      if ("refused" in outcome) httpStatus = outcome.refused;
      else if (outcome.status === "observed") return outcome;
    }
    return httpStatus === undefined
      ? { status: "unavailable" }
      : { status: "unavailable", httpStatus };
  };
}
