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
 * such as `custom_llm_provider`, which Curve Bender honours. `fetches` is a call
 * that names something by its address for the provider to load, `key` being
 * where: the provider's own servers then ask that address, outside every rule
 * of the Agent, so the address could carry anything. `unreadable` is a
 * call whose body is not
 * one JSON object with unique keys and a string `model`, or whose fallbacks
 * are not each a model's name, alone or as an object with nothing else.
 */
export type RestrictedModelRequest =
  | { readonly kind: "listing" }
  | { readonly kind: "call"; readonly models: readonly string[] }
  | { readonly kind: "rerouted"; readonly key: string }
  | { readonly kind: "fetches"; readonly key: string }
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
  const fetched = addressedKey(parsed);
  if (fetched !== null) return { kind: "fetches", key: fetched };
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

const INLINE = /^\s*data:/i;
const ADDRESS = /^\s*[a-z][a-z0-9+.-]*:/i;

/* UNIT_BOUNDARY_DESCRIPTION: the keys whose value a model never loads: what a tool was called with and answered as data, a tool's own schema, and the sources a reply cited. An address there is text of the conversation, as one in a message is. */
const NOT_LOADED: ReadonlySet<string> = new Set([
  "arguments",
  "annotations",
  "citations",
  "input_schema",
  "parameters",
  "json_schema",
  "schema",
]);

const TOOL_CALLS: ReadonlySet<string> = new Set([
  "tool_use",
  "server_tool_use",
  "mcp_tool_use",
]);

/* UNIT_BOUNDARY_DESCRIPTION: the first key that hands the provider an address to load, or null. The providers' APIs take a picture, a sound, a video or a file either as its bytes, in a `data:` address, or by where it is (`image_url`, `video_url`, `source.url`, `file_id`), and a remote tool server by its `server_url`. The whole body is walked, since a provider merges parts such as `extra_body` into the call. What a tool was called with is passed over only as an object under `messages`: elsewhere `input` is the Responses API's conversation, whatever `type` stands beside it. */
function addressedKey(value: unknown, inMessages = false): string | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = addressedKey(item, inMessages);
      if (found !== null) return found;
    }
    return null;
  }
  if (!isRecord(value)) return null;
  const calledTool =
    inMessages && typeof value.type === "string" && TOOL_CALLS.has(value.type);
  for (const [key, held] of Object.entries(value)) {
    if (NOT_LOADED.has(key)) continue;
    if (calledTool && key === "input" && isRecord(held)) continue;
    if (typeof held === "string") {
      if (key.endsWith("_url") ? !INLINE.test(held) : namesAddress(key, held))
        return key;
      continue;
    }
    const found = addressedKey(held, inMessages || key === "messages");
    if (found !== null) return found;
  }
  return null;
}

function namesAddress(key: string, held: string): boolean {
  return (
    (key === "url" || key === "file_id" || key === "file_data") &&
    ADDRESS.test(held) &&
    !INLINE.test(held)
  );
}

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
      if (
        isRecord(fallback) &&
        Object.keys(fallback).some((k) => k !== "model")
      )
        return null;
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
