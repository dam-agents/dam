# Nous agent

Runs [**Nous**](https://github.com/AI-native-Systems-Research/agentic-strategy-evolution) — a hypothesis-driven experimentation framework — as a platform agent type.
Nous is a deterministic Python orchestrator (`nous run campaign.yaml`) that drives two Claude agent roles through a structured experiment loop against a target system it clones, builds, patches, and measures.

## Why this maps cleanly onto the platform

Nous's own docs ask you to run it "inside a network-namespaced container" with bounded egress and authenticated Claude access.
The platform *is* that container: the agent pod holds **no** credentials, and Nous's Claude Agent SDK calls authenticate through the Envoy credential gateway — the same keyless path the `claude-code` harness uses.
`git`/`gh` for cloning and publishing target repos go through the same gateway.
The per-agent PVC persists campaign state across pod restarts, so `nous resume` recovers a long run.

The same inheritance makes agent telemetry work without any image change: the template sets `telemetry: true`, and when the telemetry backend is installed (`clickstack.enabled`) the pod receives the standard Claude Code OTLP env.
Both of Nous's dispatch paths — the Claude Agent SDK (which builds its subprocess env from `os.environ`) and the legacy `claude -p` fallback — pass that env through to the harness, so every planner/executor turn of a campaign exports token/cost/duration telemetry with trusted per-agent attribution — under the service name `nous` (the chart names the OTel service after the template), with the user-declared agent name riding along as a display-only resource attribute.
Gate summaries go through the OpenAI-format endpoint instead of the Claude CLI and are the one dispatch path that does not export.

## Image

Built as a mise environment over the `default` image's ([`image.toml`](image.toml)) so it inherits the `claude` CLI, the model gateway, and CA trust.
On top it adds:

- The `nous` package in a venv at `$NOUS_VENV`, a mise `pipx:` tool installed **straight from the public GitHub repo** at a pinned tag, with the `nous` CLI on `PATH`.
  No source vendoring.
- `NOUS_ALLOW_AUTO_APPROVE=1` so `--auto-approve` runs are unconditional in this pod (the design/findings human gates auto-pass) — the only approval mode this pod runs in (see `AGENTS.md`).
- `NOUS_CAMPAIGN_PARENT=/home/agent/nous-campaigns` (on the persist:true `$HOME` mount) so campaign artifacts survive pod restarts and stay out of target repos (Nous issue #239).
- A Nous-oriented [`AGENTS.md`](./rootfs/etc/AGENTS.md) as the chat-mode system context, plus the [`nous` skill](./rootfs/app/working-dir/.agents/skills/nous/SKILL.md) (CLI + campaign-authoring reference) shipped into the workspace.
- The Nous **wiki** commands (`post-campaign`, `index-wiki`, `visualize-campaign`, `visualize-registry`, `suggest-next`) vendored from the upstream repo as skills into `~/.agents/skills/` (`mise run :sync-skills`), with their render and validation scripts (`visualize_campaign.py`, `visualize_registry.py`, `validate_concepts.py`, `retrieve_wiki_context.py`) installed at image build time from the pinned release tarball into `/app/working-dir/scripts/` (seeded to `~/scripts/`).
  They turn finished campaigns' `ledger.json`/`principles.json` into a cross-campaign knowledge graph under `~/.nous/wiki/` so findings compound across runs.

## How the agent operates (chat mode)

Both harnesses are inherited unchanged from the default image; nous customizes behavior through [`AGENTS.md`](./rootfs/etc/AGENTS.md) + the skill, not the harness scripts.
The chat harness drives `nous` per `AGENTS.md`:

- **New conversation** → lists existing campaigns (running / not running) and offers a status pull or a resume.
- **Per campaign** → its own directory under `$NOUS_CAMPAIGN_PARENT`, named by a unique web-safe `run_id` (repo + question, `-2`/`-3` on collision); the target repo is cloned into `<run_id>/repo`, never in the pod root.
  `campaign.yaml` always declares `locked_parameters`.
- **Every run** → launched **auto-approved** as a **background process** (PID in `run.pid`, output in `campaign.log`) so the agent stays conversational and can poll `nous status` while it runs.
  Both design/findings gates auto-pass; a bound Slack/Telegram channel still receives gate summaries as progress.
- **Autonomous launch** → when the launch prompt carries an autonomous directive (no human will reply), the interactive doctrine is suspended: the agent self-authors the campaign, runs `--auto-approve`, and keeps its turn alive until `DONE` — see `AGENTS.md` → "Autonomous sessions".

### Kept while it runs; resume-on-restart

The agent launches every campaign as kept background work (`platform-keep`), which holds the machine awake until the campaign exits ([agent-processes](../../../docs/architecture/agent-processes.md#keeping-work)); after that it sleeps on the install's idle timeout like any agent.
A background `nous run` runs to completion on its own; no one needs to keep a terminal or SSH session open.
Should the machine stop for another reason (image upgrade, node eviction, OOM, crash), artifacts persist on `$HOME`, so the agent **resumes on the next turn** (`nous resume --auto-approve`) when it finds a dead `run.pid` whose campaign isn't `DONE`.

### Progress to Slack/Telegram — the channel bridge

[`nous-channel-bridge.py`](./rootfs/usr/local/bin/nous-channel-bridge) (shipped to `/usr/local/bin/nous-channel-bridge`) lets a campaign report into the agent's bound Slack/Telegram thread using Nous's **own** `channels:` feature — without external egress or a webhook secret on disk.
Nous's gate notifier POSTs each DESIGN/FINDINGS summary (it fires even under `--auto-approve`) to a `webhook` channel at `http://127.0.0.1:8765/gate?channel=slack`; the bridge relays it to the platform's per-agent `post` MCP tool.
It works because the image sets `NO_PROXY=127.0.0.1` (so Nous's POST stays local), the bridge's MCP call routes back through the egress gateway like the harness's own MCP calls, and the per-agent MCP endpoint authorizes by the pod's **mesh identity** (no token).
Stdlib-only; the agent launches it on demand (see `AGENTS.md`).
Needs a channel bound to the agent; delivery is best-effort.

Each summary is itself an OpenAI-format LLM call (`OPENAI_BASE_URL`).
Under LiteLLM that hits the proxy's intercept CA and a model-id `403`, so the image extends the base model-gateway shim through its hook directory ([`model-gateway.d/nous.sh`](./rootfs/usr/local/lib/model-gateway.d/nous.sh)): after the base repoints `ANTHROPIC_BASE_URL` at the in-pod gateway, it does the same for `OPENAI_BASE_URL` when that is unset or a LiteLLM endpoint.
It's sourced by the chat/terminal harness and the SSH login profile, so the whole shell env — and everything `nous` spawns — carries the gateway URL (a deliberately-distinct OpenAI endpoint is left alone).

## Harness modes

| Mode         | Entrypoint                                 | Behavior                                                                                                                                                                                                              |
| ------------ | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **chat**     | inherited claude-code (`claude-agent-acp`) | Claude Code with `nous` installed, the `nous` skill, and the Nous-oriented `AGENTS.md` — chat "run a campaign on …" and Claude drives the `nous` CLI (auto-approve, background, resume-on-restart). The primary path. |
| **terminal** | inherited claude-code                      | The Claude Code TUI in a terminal (same harness as the base image). For a hands-on shell, use **SSH** — it drops into a plain login shell with `nous` on `PATH`.                                                      |

## Build

```sh
mise run //packages/agents:oci -- nous   # the default image plus this workload's mise environment
mise run cluster:build -- agents        # rebuild + restart agent pods in the dev cluster
```

The build installs Nous from its public GitHub repo, with no local clone or vendoring.
The pinned tag is the `version` in [`image.toml`](image.toml).

`values-local.yaml` points the nous template at the locally-built `platform-nous:latest` but keeps it `enabled: false`; flip that to `true` to show it in the local catalog.

## CI / publishing

The nous image is published by CI (`.github/workflows/build.yml`): the per-arch `build-workloads` job runs after `merge-agents` — nous builds `FROM` the default image, so it pulls its base by the same per-commit tag — and `merge-workloads` publishes the multi-arch manifest to `quay.io/dam-agents/nous`.
The `publish` (Helm) job waits on `merge-workloads`.
The template is enabled by default in `values.yaml` under "Pre-configured Images" (`category: preconfigured`, `experimental: true`).

## Known follow-ups (not yet wired)

- **Schedule-driven unattended resume**: a kept campaign already runs to completion unattended.
  A platform *schedule trigger* → a "resume any running campaigns" turn would still add belt-and-suspenders recovery after a machine stop (upgrade, eviction, crash); Nous also ships a stubbed "Routines" payload builder for this.
- **MCP**: Nous ships a read-only MCP server (`bin/nous-mcp`).
  Registering it in the chat harness would make campaign data `@`-referenceable; left out of this cut to avoid perturbing Claude Code startup.
  (The campaign-authoring/CLI reference is already shipped as the `nous` skill.)
