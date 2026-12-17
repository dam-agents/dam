# GitHub Copilot Agent

Platform agent running [GitHub Copilot CLI](https://github.com/github/copilot-cli), which is an ACP agent itself (`copilot --acp`).

The harness ships in the default image every harness Template boots, built by `//packages/agents:oci` from the shared base in [`packages/agents/base`](../base/) (see [agent images](../../../docs/architecture/agent-images.md)): its tool, declared in [`image.toml`](image.toml), is baked into the default image's harness tools layer, and its files live at their image paths under [`rootfs/`](rootfs/).

## Stack

| Component | Package           | Purpose                                                                         |
| --------- | ----------------- | ------------------------------------------------------------------------------- |
| CLI       | `@github/copilot` | ACP agent for chat sessions (`--acp --stdio`) and the TUI for terminal sessions |

The npm package is a loader that runs the native binary of its platform package (`@github/copilot-linux-x64`, `-arm64`, and the musl variants), all pinned in the image lockfile.
On its first start the binary unpacks its app, about 200 MB, into `$XDG_CACHE_HOME/copilot`, which would land in every agent's persistent home.
So the tool's `postinstall` in [`image.toml`](image.toml) unpacks it once at build time into the package's `dist/` in the harness tools layer, and [`copilot-router.sh`](rootfs/usr/local/lib/copilot-router.sh) names that directory in `COPILOT_CLI_DIST_DIR`.

## Models: BYOK through the Model Router

Copilot runs on the platform's providers, never on a GitHub Copilot subscription.
[`copilot-router.sh`](rootfs/usr/local/lib/copilot-router.sh) sets Copilot's bring-your-own-key provider to the [Model Router](../../../docs/architecture/harness-config.md#the-model-router) on the pod's loopback:

- `COPILOT_PROVIDER_BASE_URL` names the router, `COPILOT_PROVIDER_TYPE=openai` and `COPILOT_PROVIDER_WIRE_API=completions` make Copilot speak Chat Completions.
  Copilot speaks one wire API per process, and Chat Completions reaches the most providers: the LiteLLM proxies, OpenAI and the platform provider.
  The Anthropic key speaks Messages only, so Copilot cannot run on it.
- `COPILOT_PROVIDER_API_KEY` gets the router's placeholder; the router drops it and owns the upstream credential.
- `COPILOT_PROVIDER_HEADERS` sends `X-Platform-Harness: copilot`, and in a terminal also the platform's session id.

With a BYOK provider set, Copilot needs no GitHub login.

### Model selection

The model is a per-turn choice.
The platform sends it over ACP as the `model` session config option before each prompt.

Copilot accepts only the models its providers list, and the `COPILOT_PROVIDER_*` variables list one: the model in `COPILOT_MODEL`.
So [`copilot-router.sh`](rootfs/usr/local/lib/copilot-router.sh) asks the router for the models it serves Copilot (`GET /v1/models`) and writes them to a providers file of the process's own, which `COPILOT_PROVIDERS_CONFIG` names.
The file has one provider, `platform`, with the router's address, placeholder key and headers.
Copilot names each model `platform/<name>`, so the runtime sends the session's model with that prefix (`valuePrefix` in the [manifest](rootfs/app/runtime-manifest.yaml)).
Copilot sends the call to the router under the model's name alone.
A file named in `COPILOT_PROVIDERS_CONFIG` wins over the variables.
A terminal starts on the session's model, or on the first listed model when the router does not list the session's model, since Copilot does not start on a model that no provider lists.

The router lists the models once its catalog is there.
While it lists none, the script writes no file and says so on stderr, and the variables start Copilot on the one model in `COPILOT_MODEL`.
The runtime puts the first model of the default provider there (`defaultModelEnv` in the [manifest](rootfs/app/runtime-manifest.yaml)).
When the catalog's models change, the runtime starts a new Copilot process, which reads the new list.
With no provider granted, the scripts name a model that does not exist, and the router refuses the first call with its reason.

`mise run //packages/agents:test:copilot-model-switch` checks the file, and with `COPILOT_CLI` naming the pinned Copilot it also switches the model of a new session and of a loaded session over ACP.
CI has no Copilot, so `COPILOT_VERSION` in the test names the version it last passed on, and `mise run //packages/agents:check:harness-patch-pins` fails when the image pins another one.
A Copilot bump runs the test against the new version before it updates `COPILOT_VERSION`.
Copilot 1.0.115 refused every model except the one its process started with when only the variables set the provider (#7570).

Copilot's calls carry no session id, so the router routes a chat call by its qualified model name alone.
While exactly one Copilot session runs a turn, the router books the call, and its spend, to that session (`sessionFromRunningTurn`); while several run at once, the call counts as no Session.

## Approvals and modes

`COPILOT_ALLOW_ALL=true` lets Copilot run every tool without asking and trusts the working directory.
The pod is the boundary, and nobody answers a permission prompt on a schedule or a channel turn.

Copilot's mode is the platform's tool approval: Autopilot is Auto mode, its only choice there, so no picker shows and Agent and Plan are not offered.
A session starts in Autopilot: an ACP session ignores `--autopilot` and starts in Agent, so the runtime sends the catalog's start mode (`deriveStartMode` in the [manifest](rootfs/app/runtime-manifest.yaml)), and `harness-terminal` passes `--autopilot`.
The Config panel stores the agent's default under `platform.mode` in `~/.copilot/settings.json`, a key Copilot itself ignores.

A session can also pick the reasoning effort.
Copilot takes it as the `reasoning_effort` config option, which it does not list in `session/new`, and sends the value to the provider as it is; with none picked, it sends `medium`.

## Mid-turn messages

Copilot's ACP server is native code with no steering method, and a second prompt during a turn cancels the running turn.
So the agent-runtime steers Copilot by [interrupt and continue](../../../docs/architecture/sessions.md#prompt-delivery) (`steering: interrupt` in the [manifest](rootfs/app/runtime-manifest.yaml)): at a steer point it cancels Copilot's turn and sends the waiting messages as a new prompt.
The checks below ran on 2026-10-29 against this image's pin.

- **Continuation.** Copilot took the new prompt in every run.
  A client cannot see whether Copilot first refused it; the runtime asks again up to three times when it does.
- **Late cancel.** The cancel never landed on the new prompt: each continued turn ended with `end_turn`.
- **Kept work.** After "Also tell me today's date" during the first command, the reply had ALPHA, BRAVO, CHARLIE and the date.
  A cancel at a steer point keeps the finished tool calls and their results.
- **Cut command.** **Send now** during `sleep 120` put the message in at once, and the command shows as stopped.
  Unlike Bob, Copilot stops the command with the processes it started: two minutes later the command had written nothing and no `sleep` was left.
- **Partial text.** **Send now** while Copilot wrote a long reply made it write the whole reply again, from a different start, until the runtime quoted the cut reply in the `<turn-continued>` notice.
  With the quote, Copilot goes on from the cut.
- **Compaction.** Copilot sizes a BYOK model's context at 128,000 tokens and compacts in the background near that size.
  Over ACP the compaction shows only as a drop of `used` in `usage_update`, with no text; `/compact` as a prompt answers "Compacted conversation history…".
  A steer that cancelled the turn as a background compaction ended kept the whole history: `used` went back up, Copilot compacted again later, and the agent still knew its task and an earlier command's output.

## Files the platform writes

- **MCP servers.** The runtime writes `~/.copilot/mcp-config.json`.
  An entry with no `tools` list exposes every tool of its server.
- **Skills.** Copilot loads skills from `~/.agents/skills`, where the platform installs them.

## Platform instructions

`COPILOT_CUSTOM_INSTRUCTIONS_DIRS=/etc/copilot` makes Copilot load every `instructions/*.instructions.md` there.
[`platform.instructions.md`](rootfs/etc/copilot/instructions/platform.instructions.md) is a link to `/etc/AGENTS.md`, so each Copilot process gets the instructions of the image it runs in.
A user's `~/.copilot/copilot-instructions.md` and `work/AGENTS.md` still load beside them.
Copilot puts an MCP server's instructions in its system prompt only for servers on its own allowlist, so `harness-chat` passes `--allow-all-mcp-server-instructions` and the platform MCP server's instructions, the Slack rules among them, reach the model (`mcpServerInstructions` in the [manifest](rootfs/app/runtime-manifest.yaml)).

The agent's own instructions are `~/AGENTS.md` ([agent instructions](../../../docs/architecture/agent-images.md#agent-instructions)).
Copilot walks up from the work directory for `AGENTS.md`, but it stops at a git root, so it misses `~/AGENTS.md` when the work directory is a repository of its own.
`COPILOT_CUSTOM_INSTRUCTIONS_DIRS` does not help there: Copilot reads only `instructions/*.instructions.md` in those directories, not an `AGENTS.md`.
So both launch scripts source [`copilot-agents-md.sh`](rootfs/usr/local/lib/copilot-agents-md.sh), which links `~/.copilot/instructions/agent.instructions.md` to `~/AGENTS.md` only while the walk misses it, also before the file exists.
Copilot does not drop a file it reaches both ways, so in any other layout the script removes its link.
The runtime starts the chat process when the agent starts, so a work directory that becomes a repository later gets the link at the agent's next start.
A regular file the owner put at that path is kept.

## Session id on commands

A command an agent runs, such as `dam`, finds its session through the variable the manifest's `sessionEnvVar` names.
Copilot sets no session id on the commands its shell tool runs, so the image ships a `preToolUse` hook in Copilot's managed policy directory, [`/etc/github-copilot/policy.d/platform-session.json`](rootfs/etc/github-copilot/policy.d/platform-session.json).
A user's settings cannot turn a managed hook off.
For the shell tool, `bash`, [`copilot-session-env.mjs`](rootfs/usr/local/lib/copilot-session-env.mjs) answers with `modifiedArgs`: the call's own arguments, its command prefixed with `export PLATFORM_SESSION_ID=<session id>;`.
The id is the `sessionId` of the hook's input, the ACP session's id, which is the platform session's id.
The manifest names `PLATFORM_SESSION_ID`.

Copilot denies a call whose hook crashes, times out or exits non-zero.
So the hook answers `{}`, no change, for every other tool and for any input it cannot read, and the policy file falls back to `{}` when `node` cannot run.
A subagent's call names the subagent's own session, so its command passes unchanged and carries no id.
The prefix is part of the command Copilot runs, so a client that shows the command may show it too.
The id only tells the platform where a command's work lands, and nothing uses it to decide access.

`mise run //packages/agents:test:copilot-session-env` checks the hook and runs in CI.
`mise run //packages/agents:test:copilot-session-hook`, with `COPILOT_CLI` naming a real Copilot, checks that a chat session's command carries the ACP session's id, and how Copilot shapes `toolArgs`.
It installs the hook in the home's `~/.copilot/hooks`, so it does not show that Copilot reads `/etc/github-copilot/policy.d`.
Its control scenario fails when Copilot sets the variable on its own, which is the moment to drop the hook.

## Startup network calls

`COPILOT_OFFLINE=true` turns off GitHub authentication, telemetry, the web tools, the GitHub MCP server and the update check, so a Copilot start asks for no egress approval.
`COPILOT_AUTO_UPDATE=false` keeps the image's pinned CLI.
The agent still reaches the web with its shell and the browser.

## Terminal sessions

`harness-terminal` starts the TUI with `--session-id` set to the platform's session id.
Copilot resumes the conversation with that id, or starts a new one under it, so a terminal session needs no pin file.

## Telemetry

Copilot has no export rail.
The Model Router records every call, which is the source of [spend](../../../docs/architecture/metrics.md).
