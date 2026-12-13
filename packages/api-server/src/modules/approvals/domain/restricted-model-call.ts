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
 * no `model` the check could read. `rerouted` is a call whose body carries a
 * key that tells LiteLLM to send it elsewhere than the model's own upstream,
 * such as `custom_llm_provider`, which Curve Bender honours. `unreadable` is a
 * call whose body is not
 * one JSON object with unique keys and a string `model`, or whose fallbacks
 * do not name each model as a string.
 */
export type RestrictedModelRequest =
  | { readonly kind: "listing" }
  | { readonly kind: "call"; readonly models: readonly string[] }
  | { readonly kind: "rerouted"; readonly key: string }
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
  const parsed = strictObject(body);
  if (parsed === null) return { kind: "unreadable" };
  const key = Object.keys(parsed).find((k) => REROUTING_KEYS.has(k));
  if (key !== undefined) return { kind: "rerouted", key };
  const models = modelsOf(parsed);
  return models === null ? { kind: "unreadable" } : { kind: "call", models };
}

const REROUTING_KEYS: ReadonlySet<string> = new Set([
  "custom_llm_provider",
  "api_base",
  "base_url",
  "user_config",
  "api_key",
]);

function strictObject(text: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  return isRecord(parsed) && !hasRepeatedKey(text) ? parsed : null;
}

function modelsOf(parsed: Record<string, unknown>): string[] | null {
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

const CLAUDE_CODE_HOST = "api.anthropic.com";

/**
 * UNIT_BOUNDARY_DESCRIPTION: whether a Restricted Agent's request goes to
 * Anthropic's API, which it may never reach. The platform opens that host for
 * every provider Connection that sets Claude Code's env, in-house ones
 * included, past any egress rule; so it is refused here, and never waits for
 * an approval, since Claude Code calls it whenever it starts. Every other
 * outside host is the egress rules' to decide.
 */
export function isClaudeCodeHost(host: string): boolean {
  return host.toLowerCase().replace(/\.$/, "") === CLAUDE_CODE_HOST;
}
