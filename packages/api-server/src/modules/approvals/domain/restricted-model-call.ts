import { hasRepeatedKey } from "./repeated-key.js";

const CALL_PATHS: ReadonlySet<string> = new Set([
  "/v1/messages",
  "/v1/messages/count_tokens",
  "/v1/chat/completions",
  "/v1/responses",
]);

const LISTING_PATHS: ReadonlySet<string> = new Set([
  "/v1/models",
  "/v1/model/info",
]);

/**
 * UNIT_BOUNDARY_DESCRIPTION: what a Restricted Agent's request to a provider
 * that serves In-house Models asks for. `listing` reads the model list or the
 * model info. `call` runs models, and `models` names every model the
 * provider may run for it: the `model` it asks for, each model of its
 * `fallbacks`, and each key and value of its `context_window_fallback_dict`,
 * since LiteLLM moves the call to those when the first model fails.
 * `refused-path` is any other path, matched exactly after the query is
 * dropped: LiteLLM's pass-through routes (`/bedrock/…`, `/vertex_ai/…`,
 * `/anthropic/…`, `/azure/…`), its files and batches reach a provider with
 * no `model` the check could read. `unreadable` is a call whose body is not
 * one JSON object with unique keys and a string `model`, or whose fallbacks
 * do not name each model as a string.
 */
export type RestrictedModelRequest =
  | { readonly kind: "listing" }
  | { readonly kind: "call"; readonly models: readonly string[] }
  | { readonly kind: "refused-path" }
  | { readonly kind: "unreadable" };

export function readRestrictedModelRequest(
  path: string,
  body: string | null,
): RestrictedModelRequest {
  const bare = path.split("?")[0] ?? "";
  if (LISTING_PATHS.has(bare)) return { kind: "listing" };
  if (!CALL_PATHS.has(bare)) return { kind: "refused-path" };
  if (body === null) return { kind: "unreadable" };
  const models = modelsOf(body);
  return models === null ? { kind: "unreadable" } : { kind: "call", models };
}

function modelsOf(text: string): string[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || hasRepeatedKey(text)) return null;
  if (typeof parsed.model !== "string" || parsed.model === "") return null;
  const models = [parsed.model];
  const fallbacks = parsed.fallbacks;
  if (fallbacks !== undefined && fallbacks !== null) {
    if (!Array.isArray(fallbacks)) return null;
    for (const fallback of fallbacks) {
      const model = isRecord(fallback) ? fallback.model : fallback;
      if (typeof model !== "string") return null;
      models.push(model);
    }
  }
  const byWindow = parsed.context_window_fallback_dict;
  if (byWindow !== undefined && byWindow !== null) {
    if (!isRecord(byWindow)) return null;
    for (const [from, to] of Object.entries(byWindow)) {
      if (typeof to !== "string") return null;
      models.push(from, to);
    }
  }
  return [...new Set(models)];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const MODEL_API_HOSTS: ReadonlySet<string> = new Set([
  "api.anthropic.com",
  "api.openai.com",
  "generativelanguage.googleapis.com",
  "aiplatform.googleapis.com",
  "api.us-east.bob.ibm.com",
]);

const MODEL_API_HOST_PATTERNS: readonly RegExp[] = [
  /^bedrock(?:-runtime|-agent-runtime)?(?:-fips)?\.[a-z0-9-]+\.amazonaws\.com$/,
  /^[a-z0-9-]+-aiplatform\.googleapis\.com$/,
  /\.openai\.azure\.com$/,
  /\.cognitiveservices\.azure\.com$/,
  /\.services\.ai\.azure\.com$/,
];

/**
 * UNIT_BOUNDARY_DESCRIPTION: whether a host is the API of a model provider
 * outside the organization: Anthropic, OpenAI, Google's Gemini and Vertex
 * AI, Amazon Bedrock, Azure OpenAI and Azure AI, and Bob's gateway. A
 * Restricted Agent's request to one is refused and never waits for an
 * approval: a model call carries a whole conversation, which no person can
 * review in one approval.
 */
export function isModelApiHost(host: string): boolean {
  return (
    MODEL_API_HOSTS.has(host) ||
    MODEL_API_HOST_PATTERNS.some((pattern) => pattern.test(host))
  );
}
