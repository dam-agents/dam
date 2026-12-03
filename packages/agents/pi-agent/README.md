# Pi Agent

Platform agent running [pi coding agent](https://github.com/badlogic/pi-mono) with persistent cross-session memory.

The harness ships in the default image every harness Template boots, built by `//packages/agents:oci` from the shared base in [`packages/agents/base`](../base/) (see [agent images](../../../docs/architecture/agent-images.md)): its tools, declared in [`image.toml`](image.toml), are baked into the default image's harness tools layer, and its files live at their image paths under [`rootfs/`](rootfs/).

## Stack

| Component | Package                                      | Purpose                                                                                                  |
| --------- | -------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Harness   | `@earendil-works/pi-coding-agent` + `pi-acp` | pi runtime fork + ACP bridge to Platform UI                                                              |
| Memory    | `@zhafron/pi-memory`                         | git-free file-based memory, auto-injected at session start; a tool of the image, loaded by `pi-platform` |

The image sets `PI_OFFLINE=1`, so Pi makes no network call at startup: no model-catalog fetch from `pi.dev` (which the egress gateway would hold for approval on every new Pi process), no version check, no install telemetry, and no install or update of the packages in `settings.json`.
That last one is why pi-memory is a tool of the image: `pi-platform` loads it with `-e`.
A home seeded before the change keeps the npm copy it installed at first boot, and `pi-platform` then does not add the image's copy, so it never loads twice.

Default model: `openai / gpt-5.4-mini`.
Change in [`app/working-dir/.pi/agent/settings.json`](rootfs/app/working-dir/.pi/agent/settings.json).

## File layout

```
usr/local/bin/
  harness-chat           ← chat-mode entrypoint (pi-acp, which runs pi through pi-platform)
  harness-terminal       ← terminal-mode entrypoint (pi-platform)
  pi-platform            ← runs pi with the platform's extensions and pi-memory loaded from the image, and links the platform instructions
usr/local/share/pi-platform/
  pi-acp-patch.mjs       ← temporary pi-acp fix, loaded by harness-chat (see "pi-acp patch")
  extensions/pi-dynamic-providers/
    index.ts             ← loaded with -e on every start; registers any of {rits, openai-proxy, amazon-bedrock} whose env vars are set
  extensions/pi-platform-telemetry/
    index.ts             ← loaded with -e on every start; exports per-call cost, stop reasons and how each Turn ended as OTLP log records (see "Session cost")
app/
  runtime-manifest.yaml  ← runtime driver config; the platform writes ~/.pi/agent/mcp.json at runtime (not seeded)
  working-dir/           ← seeds /home/agent/ on first boot
    .pi/agent/
      settings.json      ← pi config (→ ~/.pi/agent/)
      auth.json          ← placeholder credentials
      APPEND_SYSTEM.md   ← appended to the system prompt (global)
      memory/MEMORY.md   ← a seeded memory file, so pi-memory never starts its first-run interview
```

## Platform instructions

`pi-platform` links `~/.pi/agent/AGENTS.md`, Pi's global context file, to `/etc/AGENTS.md` at every start, so the platform instructions never sit in a file the owner edits.
Pi reads the global file first, then one file in each directory from `/` down to the work directory, the first of `AGENTS.override.md`, `AGENTS.md` and `CLAUDE.md` it finds there, so the agent's own `~/AGENTS.md` and `work/AGENTS.md` load after it ([agent instructions](../../../docs/architecture/agent-images.md#agent-instructions)).
A regular file the owner put at `~/.pi/agent/AGENTS.md` is kept, and then replaces the platform instructions for that agent.

## MCP servers

MCP servers arrive the platform way, as runtime-channel contributions written to `~/.pi/agent/mcp.json` (see [`runtime-manifest.yaml`](rootfs/app/runtime-manifest.yaml)), not through `session/new.mcpServers`: pi-acp advertises no MCP capabilities, so the file is the only path.
Every entry carries `"exposure": "direct"`, so Pi declares its tools to the model like a built-in tool instead of hiding them behind codemode.
Pi names them `mcp__<server>__<tool>` with `-` replaced by `_`, e.g. `mcp__platform_outbound__report_result`.
`pi mcp list` in the terminal connects to each server and lists its tools.

The platform server learns which session calls it from the `x-platform-session-ref` header, which other harnesses get on the entry `session/new`, `session/load` and `session/resume` carry.
Pi's entry in `mcp.json` names the variable instead, `"x-platform-session-ref": "${PLATFORM_SESSION_REF}"` (the `sessionRef` of the manifest's `mcp-entry` binding), and Pi fills it in when it connects.
The [pi-acp patch](#pi-acp-patch) starts each session's pi with `PLATFORM_SESSION_REF` set to the ref of that session's `session/new` or `session/load`, and a pi it starts again for a later prompt keeps the session's ref, so two sessions running at once each send their own and a reloaded session sends the one it had.
A pi that serves no chat session, as in the terminal, starts on the image's blank `PLATFORM_SESSION_REF`: Pi does not connect a server whose header names an unset variable, and the platform reads a blank ref as none.

## Providers and models

### The Model Router

On the platform every model call Pi makes goes to the agent-runtime [Model Router](../../../docs/architecture/harness-config.md#the-model-router) on the machine's loopback.
When `PLATFORM_MODEL_ROUTER_SERVES` is set (the runtime sets it beside `PLATFORM_MODEL_ROUTER_URL` when a granted provider is routed for Pi), [`pi-dynamic-providers`](rootfs/usr/local/share/pi-platform/extensions/pi-dynamic-providers/index.ts) registers one provider, `platform`, from the router's `/v1/models`: every granted provider's models under qualified names (`ibm/gpt-5.5`, `cb/rits/zai-org/glm-5-3`), each on the API it speaks best among its provider's dialects (Responses for OpenAI-family ids, Messages for Claude ids, chat completions otherwise), with limits, reasoning, cache marks and thinking format from the catalog's metadata, and no prices (see "Session cost").
The router owns the credential, so the provider's key is a placeholder for pi-acp's auth gate, and Pi's built-in `openai` and `anthropic` providers are turned off.
`pi-platform` starts Pi on `--provider platform --model <session model>` with one shared config directory; a session switching among a GPT, a GLM and a Claude model sends each call on its own API to the router.
A web terminal with no session model starts on the saved router default, else the platform's preferred work model the runtime names in `PLATFORM_PREFERRED_MODEL`, and only then on the router's first listed model.
A session on an AWS Bedrock model runs in a Pi process of its own on Pi's built-in `amazon-bedrock` provider, with the router as its Bedrock Runtime endpoint (`AWS_ENDPOINT_URL_BEDROCK_RUNTIME`, `/bedrock/<connection id>`): the extension offers every inference profile the region lists, adds the ones Pi's catalog does not know, and names the harness and the session on each call, so the router books it.
That process keeps the files the extension rewrites in a lease directory of its own (`~/.pi/leases/bedrock`), so it and a routed Pi running beside it never overwrite each other's default model or provider list.
The sections below describe Pi's other native providers, which a routed runtime does not use.

Pi natively supports a long list of API-key providers (OpenAI, Mistral, Groq, DeepSeek, Cerebras, xAI, OpenRouter, Gemini, Fireworks, Hugging Face, ZAI, MiniMax, …) plus any OpenAI-Completions / OpenAI-Responses / Anthropic-Messages / Google-Generative-AI compatible endpoint via [`models.json`](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/models.md) or [extensions](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/extensions.md).
Authoritative reference: [pi providers](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/providers.md) for env-var names, auth-file shape, and resolution order; [pi models](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/models.md) for the `models.json` schema and `compat` flags.

On the platform the actual credential never lives in the machine's env.
The machine carries a placeholder; the [credential gateway](../../../docs/architecture/credential-gateway.md) — Envoy in a pod of its own, beside the machine — terminates outbound TLS and rewrites the auth header using a [generic secret](../../../docs/architecture/security-and-credentials.md) scoped to the provider's host.
The flow is the same for every provider — only the host pattern and (occasionally) the injection header change.

### Built-in API-key providers

Three steps to enable any pi built-in provider:

1. **Set the provider's env var to a non-empty placeholder** so pi's [credential resolution](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/providers.md#resolution-order) recognizes the provider.
   Set it as the connection's env mapping (for example `OPENAI_API_KEY` with the placeholder `dummy-placeholder`), not in the image env or the agent's env.
   The platform rewrites the connection's placeholder to name the connection, which an agent that requires named connections needs, and an env var set elsewhere overrides it.
   The literal value pi sends on the wire is rewritten by the credential gateway before the request leaves the machine.

2. **Create a generic secret on the platform** scoped to the provider's host.
   The default injection (`Authorization: Bearer {value}`) is correct for almost every provider in the table below.
   Override `injectionConfig.headerName` (and optionally `valueFormat`) only for providers that deviate (`x-api-key`, `RITS_API_KEY`, `Token {value}`, …).

3. **Select the model** in [`settings.json`](rootfs/app/working-dir/.pi/agent/settings.json) (`defaultProvider` / `defaultModel`) or via `/model` at session start.

#### Provider env vars and host patterns

Sourced from pi-mono [`env-api-keys.ts`](https://github.com/badlogic/pi-mono/blob/main/packages/ai/src/env-api-keys.ts) and [`models.generated.ts`](https://github.com/badlogic/pi-mono/blob/main/packages/ai/src/models.generated.ts) — pi's resolution order is documented in [providers.md](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/providers.md#resolution-order).

| Provider                  | pi `provider` id    | Env var(s) (placeholder in the machine, real value in a K8s Secret the gateway mounts) | Host pattern                        |
| ------------------------- | ------------------- | -------------------------------------------------------------------------------------- | ----------------------------------- |
| Anthropic                 | `anthropic`         | `ANTHROPIC_API_KEY` (or `ANTHROPIC_OAUTH_TOKEN`)                                       | `api.anthropic.com`                 |
| OpenAI                    | `openai`            | `OPENAI_API_KEY`                                                                       | `api.openai.com`                    |
| DeepSeek                  | `deepseek`          | `DEEPSEEK_API_KEY`                                                                     | `api.deepseek.com`                  |
| Mistral                   | `mistral`           | `MISTRAL_API_KEY`                                                                      | `api.mistral.ai`                    |
| Groq                      | `groq`              | `GROQ_API_KEY`                                                                         | `api.groq.com`                      |
| Cerebras                  | `cerebras`          | `CEREBRAS_API_KEY`                                                                     | `api.cerebras.ai`                   |
| xAI                       | `xai`               | `XAI_API_KEY`                                                                          | `api.x.ai`                          |
| OpenRouter                | `openrouter`        | `OPENROUTER_API_KEY`                                                                   | `openrouter.ai`                     |
| Vercel AI Gateway         | `vercel-ai-gateway` | `AI_GATEWAY_API_KEY`                                                                   | `ai-gateway.vercel.sh`              |
| ZAI                       | `zai`               | `ZAI_API_KEY`                                                                          | `api.z.ai`                          |
| Google Gemini (AI Studio) | `google`            | `GEMINI_API_KEY`                                                                       | `generativelanguage.googleapis.com` |
| Hugging Face              | `huggingface`       | `HF_TOKEN`                                                                             | `router.huggingface.co`             |
| Fireworks                 | `fireworks`         | `FIREWORKS_API_KEY`                                                                    | `api.fireworks.ai`                  |
| OpenCode Zen              | `opencode`          | `OPENCODE_API_KEY`                                                                     | `opencode.ai` (path `/zen/`)        |
| OpenCode Go               | `opencode-go`       | `OPENCODE_API_KEY`                                                                     | `opencode.ai` (path `/zen/go/`)     |
| Kimi For Coding           | `kimi-coding`       | `KIMI_API_KEY`                                                                         | `api.kimi.com` (path `/coding/`)    |
| MiniMax                   | `minimax`           | `MINIMAX_API_KEY`                                                                      | `api.minimax.io`                    |
| MiniMax (China)           | `minimax-cn`        | `MINIMAX_CN_API_KEY`                                                                   | `api.minimaxi.com`                  |

> **Anthropic — prefer the dedicated provider.** Platform ships a first-class Anthropic provider that handles the OAuth-vs-API-key shape and is wired into the Configure Agent UI as the *Anthropic secret* type.
> The plain env-var path above does work, but the dedicated provider is the recommended way and the tRPC router rejects `hostPattern` / `pathPattern` / `injectionConfig` on Anthropic secrets to keep the two paths from drifting.

> When two providers share a host (OpenCode Zen vs Go) or a single host serves several pi providers, scope the secret with `pathPattern` so each credential matches only its own sub-path.

#### Provider errors in the chat

pi-acp ends a turn whose model request failed as a clean, empty `end_turn` and drops Pi's error (upstream [svkozak/pi-acp#135](https://github.com/svkozak/pi-acp/issues/135)), so a refused model, an expired key or a throttled request would read as silence.
The [pi-acp patch](#pi-acp-patch) fails such a turn with `Model request failed: <error>`, after Pi's own retries, so a call that recovers stays a normal reply.
The chat then shows its failed-message card, and Slack and Telegram post their failure reply, as for Claude Code.
The prefix matters: the ACP library reads a thrown message as JSON when it can, and a provider error such as `503 status code (no body)` then still matches the chat's outage pattern (`failed: 503`).
Pi retries a 5xx, a 429, an overloaded provider, a timeout or a lost connection 3 times, after 2, 4 and 8 seconds, and pi-acp writes each retry into the reply as text.
The patch drops those lines too: the card offers Retry only for a reply with no text, and during a known outage the chat's status line already says that the agent keeps trying.
The terminal shows Pi's own error and retry lines.

#### Other providers (env vars from pi-mono; Platform integration not validated end-to-end)

These providers have additional configuration shapes (per-resource URLs, AWS credential chain, OAuth, SA-key files).
The env vars below are what pi-mono reads; whether they compose cleanly with the credential gateway's wire-level header rewrite hasn't been verified for each — confirm before relying on them in production.

| Provider                        | pi `provider` id    | Auth env vars                                                                                                                                                                                                                                                                                                                      | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Azure OpenAI                    | `azure`             | `AZURE_OPENAI_API_KEY` plus `AZURE_OPENAI_BASE_URL` (or `AZURE_OPENAI_RESOURCE_NAME`), optional `AZURE_OPENAI_API_VERSION`, `AZURE_OPENAI_DEPLOYMENT_NAME_MAP`                                                                                                                                                                     | Host is your Azure resource (e.g. `<resource>.openai.azure.com`). Should work with the placeholder-env + generic-secret pattern, but not validated.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Amazon Bedrock                  | `amazon-bedrock`    | One of: `AWS_PROFILE`; `AWS_ACCESS_KEY_ID` + `AWS_SECRET_ACCESS_KEY`; `AWS_BEARER_TOKEN_BEDROCK`; `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI` / `_FULL_URI`; `AWS_WEB_IDENTITY_TOKEN_FILE`. Optional: `AWS_REGION`, `AWS_BEDROCK_FORCE_CACHE`, `AWS_ENDPOINT_URL_BEDROCK_RUNTIME`, `AWS_BEDROCK_SKIP_AUTH`, `AWS_BEDROCK_FORCE_HTTP1` | Host: `bedrock-runtime.<region>.amazonaws.com`. Supported through the platform's **AWS Bedrock** provider with a Bedrock API key: the gateway injects it as `Authorization: Bearer`, and the agent holds only a placeholder `AWS_BEARER_TOKEN_BEDROCK`. The `pi-dynamic-providers` extension selects `amazon-bedrock` and the connection's model pin, adding the pin to `models.json` only when Pi's built-in list lacks it, and narrows Pi's model list to the region's active inference profiles, listed through the same gateway (`AWS_ENDPOINT_URL_BEDROCK`). IAM access keys and assumed roles (SigV4, computed in the machine against the secret) are not supported. |
| Google Vertex AI                | `google-vertex`     | `GOOGLE_CLOUD_API_KEY` **or** `GOOGLE_APPLICATION_CREDENTIALS` (SA key file) **or** ADC + `GOOGLE_CLOUD_PROJECT` + `GOOGLE_CLOUD_LOCATION`                                                                                                                                                                                         | Host: `<location>-aiplatform.googleapis.com`. The API-key path may work with a generic secret; SA-key / ADC paths require a file mount and aren't a generic-secret shape. Untested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| GitHub Copilot                  | `github-copilot`    | `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, or `GITHUB_TOKEN`                                                                                                                                                                                                                                                                              | Host: `api.individual.githubcopilot.com`. pi's documented path is OAuth via `/login`, with tokens stored in `~/.pi/agent/auth.json`. Untested with a generic secret.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| OpenAI Codex (ChatGPT)          | (Codex Responses)   | OAuth via `/login` — no env var                                                                                                                                                                                                                                                                                                    | Host: `chatgpt.com/backend-api`. ChatGPT subscription only; not appropriate for production.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Google Gemini CLI / Antigravity | `google-gemini-cli` | OAuth via `/login`, optional `GOOGLE_CLOUD_PROJECT` for paid Cloud Code Assist                                                                                                                                                                                                                                                     | Hosts: `cloudcode-pa.googleapis.com`, `daily-cloudcode-pa.sandbox.googleapis.com`. Untested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

### Custom OpenAI-compatible servers (models.json)

For self-hosted vLLM / Ollama / LM Studio / internal proxies that aren't in pi's built-in list, register the provider in `~/.pi/agent/models.json` (seed via `app/working-dir/.pi/agent/models.json`):

```json
{
  "providers": {
    "internal-vllm": {
      "baseUrl": "https://vllm.internal.example.com/v1",
      "api": "openai-completions",
      "apiKey": "dummy-placeholder",
      "authHeader": true,
      "models": [{ "id": "qwen2.5-coder-32b" }]
    }
  }
}
```

Then create a generic secret on the platform with `hostPattern: vllm.internal.example.com` and the default Bearer injection.
The literal `apiKey` is a placeholder satisfying [pi-acp's per-session auth gate](#pi-acp-auth-gate); the credential gateway rewrites the header on the wire.
The full `models.json` schema (`compat`, `reasoning`, `contextWindow`, `thinkingFormat`, `headers`, `modelOverrides`) is in [pi models.md](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/models.md).

For non-Bearer auth, override `injectionConfig` on the secret instead of changing `models.json`:

| Provider style              | `injectionConfig.headerName` | `injectionConfig.valueFormat` |
| --------------------------- | ---------------------------- | ----------------------------- |
| OpenAI-compatible (default) | `Authorization` (default)    | `Bearer {value}` (default)    |
| Anthropic-compatible proxy  | `x-api-key`                  | `{value}`                     |
| Portkey                     | `x-portkey-api-key`          | `{value}`                     |
| RITS                        | `RITS_API_KEY`               | `{value}`                     |

### RITS (custom provider via extension)

The `pi-platform` launcher passes the lease's provider and explicit model through Pi's command-line options.
Pi refuses a provider without a model, so a lease that names no model (the agent's default lease) runs on the model saved in Pi's settings, else the provider's pin.
Pi reads saved defaults before loading extensions, so an extension writing new defaults cannot select the first turn's model by itself.
This also keeps a saved Anthropic default from redirecting a LiteLLM session.
The launcher also unsets `ANTHROPIC_AUTH_TOKEN`: LiteLLM connections set it as a placeholder for Claude Code, and Pi would count it as an Anthropic key, so a session with no model would go to api.anthropic.com and fail with `invalid x-api-key`.
An Anthropic API-key connection sets `ANTHROPIC_API_KEY`, which Pi still reads.
OpenAI-named models on the proxy use Responses, which supports GPT tools together with reasoning.
Opaque aliases still use Chat Completions until discovery supplies API metadata.

The [`pi-dynamic-providers`](rootfs/usr/local/share/pi-platform/extensions/pi-dynamic-providers/index.ts) extension ships in the image, not the home seed: the home is seeded once, so an extension copied there would never pick up a later image's fix.
`pi-platform` loads it with `-e` on every start (pi-acp runs pi through it via `PI_ACP_PI_COMMAND`, and the terminal entrypoint calls it directly), and removes the copy that homes seeded before the move still carry, so it never loads twice.
It registers a `rits` provider (tuned for vLLM, what RITS runs) and/or an `openai-proxy` provider — each activates only when its env vars are set — and mirrors the resulting config into `~/.pi/agent/models.json` and `~/.pi/agent/auth.json`.
Both providers stream through pi-ai's Chat Completions or Responses implementation with a `fetch` of the extension's own, which hands pi-ai a chunk's reasoning before the content that shares it.
The extension takes both implementations from `@earendil-works/pi-ai/compat`: Pi resolves an extension's `@earendil-works/pi-ai` imports only for the root, `compat`, `oauth` and `providers/all`, so a deeper subpath fails to load and the provider runs without that `fetch`.
On Chat Completions, `openai-proxy` sends the output limit as `max_completion_tokens`, which every model behind the IBM LiteLLM proxy honors (some refuse `max_tokens`), and asks for streamed token counts, so each reply reports its real usage.
Pi reads a reply that stopped at the output limit with an output below that limit as a full context and drops it from the conversation; without counts every output is 0.
Some models report a few tokens less than the limit when cut (Gemini on IBM LiteLLM: 4), so the extension reports the output of a Chat Completions reply that ends with `length` as the request's limit.
Requests to Claude models on `openai-proxy` carry Anthropic cache markers, because the proxy caches a Claude prompt only when the request marks it; GPT models cache on their own.
`rits` keeps `max_tokens` and does not ask for counts (vLLM direct, untested).
Use an extension instead of a static `models.json` entry when provider knobs need to be derived from env vars at machine start.

| Env var                | Required | Default  | Purpose                                                                                                                                    |
| ---------------------- | -------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `RITS_URL`             | yes      | —        | Endpoint URL; `/v1` is appended if missing.                                                                                                |
| `RITS_MODEL`           | yes      | —        | Model identifier.                                                                                                                          |
| `RITS_REASONING`       | no       | `false`  | Enable pi's thinking UI for reasoning-capable models.                                                                                      |
| `RITS_CONTEXT_WINDOW`  | no       | `128000` | Context window in tokens.                                                                                                                  |
| `RITS_MAX_TOKENS`      | no       | `16384`  | Max output tokens.                                                                                                                         |
| `RITS_THINKING_FORMAT` | no       | —        | `qwen`, `qwen-chat-template`, `zai`, `reasoning_effort`, or `openrouter` — request-body hint for servers with a matching reasoning parser. |

The API key is **not** an env var in the machine.
Configure it as a generic secret on the platform with `injectionConfig.headerName: RITS_API_KEY`, `injectionConfig.valueFormat: {value}`, and a host pattern matching your RITS deployment.
The credential gateway injects the header on outbound traffic at the proxy layer.

To make RITS the default model, edit `settings.json`:

```json
"defaultProvider": "rits",
"defaultModel": "<value of RITS_MODEL>"
```

### pi-acp auth gate

`pi-acp` treats a new session as unauthenticated when `pi` reports no available models, and mid-session it turns provider errors mentioning API keys, `401`, or `403` into ACP auth-required errors.
Both are satisfied without a real credential because every provider carries a *placeholder* key: the seeded `auth.json` entry, the placeholder env var for built-in providers, a placeholder `apiKey` in `models.json` for custom OpenAI-compatible servers, or the extension mirroring its `registerProvider` config to `models.json` on load.
The real credential is injected by the gateway on the wire, so a `401` from the provider means the generic secret's host pattern did not match the request — not that the placeholder is wrong.

Pi system prompt conventions:

| File                           | Scope         | Behaviour                          |
| ------------------------------ | ------------- | ---------------------------------- |
| `~/.pi/agent/SYSTEM.md`        | global        | replaces the default system prompt |
| `.pi/SYSTEM.md`                | project (cwd) | replaces the default system prompt |
| `~/.pi/agent/APPEND_SYSTEM.md` | global        | appended to the system prompt      |
| `.pi/APPEND_SYSTEM.md`         | project (cwd) | appended to the system prompt      |

> **`app/working-dir/`** seeds `/home/agent/` on first boot.\
> Nothing seeds `/home/agent/work/`, the cwd where pi-acp spawns: a Starter Kit clones its repository there, and the seed refuses a non-empty directory.\
> **`app/working-dir/.pi/agent/`** seeds `~/.pi/agent/` — pi's global config directory.

## pi-acp patch

pi-acp 0.0.34 keeps one live pi process per connection: every `session/new` and `session/load` kills the pi of every other session, and a turn already running there never gets its `session/prompt` answer, because pi-acp ends a turn only on pi's `agent_settled` event (upstream [svkozak/pi-acp#152](https://github.com/svkozak/pi-acp/issues/152)).
The agent-runtime runs every session of an Agent through one pi-acp, so a schedule firing, a new chat, a Slack turn, a sub-agent or opening an old session froze whatever turn was running, and the platform kept showing it as running.
Stop did not help: pi-acp had already forgotten the session.

pi-acp also ends every turn with `end_turn`, even when the reply stopped at the output limit, and the replay of a reopened chat carries no stop reason, so the chat cannot mark a cut reply.
It ends a turn whose model request failed the same way, and writes each of Pi's retries into the reply ([Provider errors in the chat](#provider-errors-in-the-chat)).

Pi 1.3.0 takes a message into its running work with its `steer` RPC: it reads the message after the current tool calls and before the next model call.
pi-acp 0.0.34 does not expose it, so a message sent while Pi worked waited for the whole turn.
Upstream [svkozak/pi-acp#115](https://github.com/svkozak/pi-acp/pull/115) adds `_session/steering`, but it answers `injected` as soon as Pi queued the message.
Pi queues a steer even after its run has ended, so such a message waits for some later prompt, or is lost when pi exits.

pi-acp stores the path of a session's file at `session/new`, but Pi writes that file only at the session's first message.
When the session's pi exits before that message (a kill, the agent-runtime's idle close, or a harness restart for an env change), pi-acp starts a new pi with `--session <stored path>`.
Pi finds no file there and starts a new session under a new id.
The `pi-dynamic-providers` extension stamps every model call with Pi's current id, so the Model Router booked every later call of the session to no session.

Until upstream fixes these, [`pi-acp-patch.mjs`](rootfs/usr/local/share/pi-platform/pi-acp-patch.mjs) edits pi-acp's bundle in memory as it loads.
`harness-chat` adds it to `NODE_OPTIONS` with `--import`, and the hook removes itself from `NODE_OPTIONS` so pi and its tools do not inherit it.
It patches fourteen things:

- `session/new` and `session/load` no longer close other sessions.
- pi-acp advertises `session/close`, so the agent-runtime closes idle sessions and their pi processes instead of letting them pile up.
- A pi process that exits fails its running and queued turns with an error instead of leaving them unanswered.
- The next prompt to a session whose pi died starts a new pi on the same session file.
- When pi never wrote that file, the new pi starts with `--session-id <session id>` in place of `--session <path>`, so Pi keeps the platform's session id.
  Pi 1.5.1 opens the session file in the working directory whose header has that id, or starts a new session under it; this covers every later restart too, since pi-acp keeps the path it stored first.
- pi-acp does not run `npm view @earendil-works/pi-coding-agent` at each new session, so no "New version available" notice starts the first reply (upstream [svkozak/pi-acp#72](https://github.com/svkozak/pi-acp/issues/72): no setting turns it off).
  The platform pins the Pi version, so the user cannot act on that notice.
- A turn whose last reply stopped at the output limit (Pi's `length`) ends with `max_tokens`.
- On `session/load`, the replayed text of such a reply carries `_meta.platform.stopReason: "max_tokens"`, so a reopened chat still marks the cut.
- On `session/load`, a reply's thinking replays as thought chunks, and each replayed tool call keeps the arguments its assistant message carried, so a reopened chat keeps the reasoning and a bash step keeps its command ([svkozak/pi-acp#144](https://github.com/svkozak/pi-acp/pull/144) covers the arguments alone).
- A `write` or `edit` step is titled with the file it touched, live and on replay, instead of just the tool's name.
- A turn whose last model request failed (Pi's `error`) fails with `Model request failed: <Pi's error>`.
- pi-acp writes no `Retrying (attempt n/3, …)` or `Retry finished, resuming.` text into the reply.
- Each session's pi starts with `PLATFORM_SESSION_REF` set to the session ref of its `session/new` or `session/load` (see [MCP servers](#mcp-servers)).
  pi-acp advertises no MCP capabilities, so without this a Pi session calls the platform tools anonymously.
- pi-acp advertises steering in its `initialize` answer and serves `_session/steering` with Pi's `steer` RPC.
  It answers `injected` only when Pi starts the message as a user message of the running run, matched by its text as Pi matches it.
  When the run settles first, it clears Pi's queue with `clear_queue` and answers `promptRequired`, so the agent-runtime sends the message as the next prompt.
  A steer with no running turn, or with an image, which Pi's steer path does not resize, answers `promptRequired` and reaches no Pi.

The hook patches only pi-acp 0.0.34 and only when every edit matches the bundle exactly.
Otherwise it loads pi-acp unchanged and prints `pi-acp-patch: not applied …` to the machine's log.
**To remove it** once a pi-acp release fixes #152, #72 and #135, reports `max_tokens`, writes no retry lines, replays a session's thinking and its tool calls' arguments, names a file step after its file, hands pi the session ref (or takes HTTP MCP servers), serves `_session/steering` with an answer that waits until Pi takes the message (#115 alone does not) and restarts pi on a session pi never wrote under the session's own id: bump `npm:pi-acp` in [`image.toml`](image.toml), delete `pi-acp-patch.mjs` and its check ([`check/pi-acp-patch`](../.mise/tasks/check/pi-acp-patch)), and drop the `NODE_OPTIONS` line from `harness-chat`.
A release that fixes only some of the ten lets you drop just their edits.
A release that fixes #135 but still writes retry lines keeps the edit that drops them.
That check fails on any pi-acp bump while the patch is still in place, so a bump is the moment to decide.

## Session cost

On the Model Router, a Pi session's cost is the platform's measured spend, the figure the Usage page shows.
Pi prices no router model itself: `pi-dynamic-providers` registers them at zero rates.
The router returns each call's id in `x-platform-call`; the extension writes it into the session as a pending note (a `platform_cost_pending` custom entry) and asks the router's `/platform/call-costs` for its cost every `PI_CALL_COST_POLL_MS` (2 s).
Once the api-server's ledger has priced the call, its cost joins the session as a Pi `usage` entry (`platform_cost`) with no tokens and the call id as its note, which `/session` and the status line add up.
A turn never waits for its cost, so a call the ledger has not priced yet counts a moment later.
The Pi process that made the call need not live to see it: the platform closes an unwatched chat 3 s after its turn, and the next time the session is opened, the extension asks again for every pending note that has no `usage` entry yet.
A call on a free provider (Curve Bender) or one the platform does not price (OpenAI) adds nothing, as on the Usage page, and neither does one the ledger has no price for `PI_CALL_COST_WAIT_MS` (2 min) after it; each still gets a `usage` entry of no cost, so it is not asked about again.

Without the router, Pi prices every model call itself, at the per-token rates of the model it registered.
A model behind an OpenAI-compatible proxy (`openai-proxy`, `rits`) comes with no rates, so `pi-dynamic-providers` gives it the list price of the same model at its vendor in Pi's built-in catalog, matched by the id without its routing prefix (`aws/claude-opus-4-8` costs what `anthropic`'s `claude-opus-4-8` costs).
Only vendors count (Anthropic, OpenAI, Google, Mistral, DeepSeek, xAI), not resellers such as Bedrock that list the same model at a markup; a model no vendor lists stays free.

Pi has no OpenTelemetry exporter, so the `pi-platform-telemetry` extension posts one OTLP/HTTP JSON log record per model call (`pi.api_request`, with the token counters, `cost_usd_micros`, `session.id` and `prompt.id`) and one per prompt (`pi.user_prompt`) to `$OTEL_EXPORTER_OTLP_ENDPOINT/v1/logs`.
Each `pi.api_request` also carries the model's `stop_reason` (`stop`, `toolUse`, `length`, `error`, `aborted`), the provider's own `raw_stop_reason`, and the `error` Pi got for a failed call; a failed call is exported even when it used no tokens.
When a prompt's run settles, one `pi.turn_end` record says how the Turn ended: `calls`, the last call's `stop_reason`, the role of the `last_message`, whether that call `answered` with text, and whether it was `aborted`.
A Turn that stops after a tool call with no answer shows as `answered=false`, so telemetry tells a model that ended its turn without text from one that failed or was cut off.
It stays off unless `OTEL_LOGS_EXPORTER=otlp`, which the harness catalog's `pi` telemetry rail sets when the telemetry backend is on.
On the router their `cost_usd_micros` is 0, and the platform takes the cost of each call from its own ledger instead (see [observability](../../../docs/architecture/observability.md#agent-export)).
No prompt text or reply leaves the agent.

## Memory scopes

Memory lives in `/home/agent/`, on the machine's disk, so everything survives restarts and hibernation.
The two scopes:

| Scope                 | Path                  | What goes here                                                                  |
| --------------------- | --------------------- | ------------------------------------------------------------------------------- |
| **Personal** (global) | `~/.pi/agent/memory/` | Identity, user profile, preferences — facts about the user, not about a project |
| **Project** (future)  | `work/memory/`        | Per-workspace context: tech stack, architecture decisions, repo-specific facts  |

`@zhafron/pi-memory` uses the personal scope by default (`memoryDir: ~/.pi/agent/memory`).
Project-scope memory is not yet implemented.

### Memory files (personal scope)

| File                  | Auto-injected | Purpose                                     |
| --------------------- | ------------- | ------------------------------------------- |
| `MEMORY.md`           | yes           | Durable facts, decisions, preferences       |
| `IDENTITY.md`         | yes           | Agent name, persona, behavioral rules       |
| `USER.md`             | yes           | User profile (name, role, preferences)      |
| `daily/YYYY-MM-DD.md` | no            | Daily activity log (read via `memory` tool) |

### First-run bootstrap

`@zhafron/pi-memory` copies its four empty templates and a `BOOTSTRAP.md` interview script into a home that holds no `MEMORY.md`.
While `BOOTSTRAP.md` exists, every turn carries the interview script and a setup reminder, and the script asks what to name the agent, which the platform already decides.
The seed carries a `MEMORY.md`, so a new agent skips the interview: its memory is injected from the first turn, and it asks for the user's name and work only when the user greets it with no task (`APPEND_SYSTEM.md`).
It must stay non-empty: a `MEMORY.md` with nothing in it injects nothing, and then pi-memory drops its `## Memory` tool instructions too.
This holds for pi-memory 1.0.2, which tests only `MEMORY.md`; a bump must recheck it.

### Memory tool

```
memory --action read    --target memory|identity|user|daily [--date YYYY-MM-DD]
memory --action write   --target memory|identity|user|daily --content "..." [--mode append|overwrite]
memory --action search  --query "..."
memory --action list
```

## Usage

```sh
mise run cluster:install        # first time
mise run cluster:build -- agents    # rebuild after changes
```

Create an agent from the **pi-agent** template in the Platform UI and open a session.

## Upgrading existing instances

The init seeder runs once (guarded by `/home/agent/.initialized`).
After an image rebuild, existing instances won't pick up `app/working-dir/` changes automatically.
Options:

- Create a fresh instance (gets the new seed)
- Delete `/home/agent/.initialized` in the machine and restart it

A reseed does not finish a `BOOTSTRAP.md` an earlier image left pending, and it does not replace `APPEND_SYSTEM.md` either: the copy keeps a file that is already there.
Such an agent keeps the old instructions and the interview until the user answers it or deletes `BOOTSTRAP.md`, and it keeps the codename until the owner deletes `~/.pi/agent/APPEND_SYSTEM.md` by hand.
