# Architecture

Last verified: 2026-12-02

DAM runs AI agents on your own Kubernetes cluster.
Each agent works in a virtual machine of its own, talks to people in the browser, Slack or Telegram, and calls GitHub, model providers and other services — without ever holding a credential.
The six pictures below explain the system in that order: read them first, then follow the links to the page that owns each part.
Every box and every arrow across a boundary names the code it stands for, and the docs check fails when that code is gone ([how to change a picture](guidelines/documentation-guidelines.md#diagrams)).

## The platform at a glance

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/overview.dark.svg">
  <img src="diagrams/overview.light.svg" alt="The api-server, the controller, the gateway pod and the agent machine on its VM runner, and the calls between them">
</picture>

The **api-server** is the one door for people: it signs them in, relays their chat to the agent and decides what an agent may send out.
The **controller** turns each Agent into running parts — a machine on its owner's **VM runner** and a **gateway** — and puts idle ones to sleep.
The two never call each other; they meet in the Agent Store.
More: [platform-topology](architecture/platform-topology.md), [persistence](architecture/persistence.md).

## Trust boundaries and identities

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/trust-and-identities.dark.svg">
  <img src="diagrams/trust-and-identities.light.svg" alt="The trust zones: people outside, the trusted platform, the gateway pod holding one owner's Secrets, the runner pod holding none, and the identity each call carries">
</picture>

People prove who they are with a Keycloak token or an API key, and the api-server checks one on every call.
A gateway proves which Agent it serves with its mesh identity.
The controller reaches a runner with that runner's own token over TLS.
The machine runs untrusted code, so it holds no platform credential and no Kubernetes token: what it can reach is decided by the network alone, and an Agent's own `secretRef` is the one way its owner puts a value into it.
The boundary between agents is per owner: one owner's machines share a runner.
More: [security-and-credentials](architecture/security-and-credentials.md).

## Credentials are added at the gateway

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/credential-injection.dark.svg">
  <img src="diagrams/credential-injection.light.svg" alt="A request leaves the machine with a placeholder; the gateway ends its TLS, asks the api-server whether it may go, adds the real credential from the Secret mounted on the gateway pod, and forwards it">
</picture>

The machine can reach one address, its gateway, and every name it looks up resolves there.
The gateway asks the api-server about each request — allow, hold for a person, or deny — and adds the real credential only on the way out, so a stolen placeholder is worth nothing outside the install.
More: [credential-gateway](architecture/credential-gateway.md), [connections](architecture/connections.md), [tool-approval](architecture/tool-approval.md), [spend-limits](architecture/spend-limits.md).

## An agent's machine

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/machine-and-runner.dark.svg">
  <img src="diagrams/machine-and-runner.light.svg" alt="One runner pod per owner holds a machine per agent; platform-init mounts the Machine Disk and starts agent-runtime, which runs the harness; the controller drives the runner's machine API, and the machine's only way out is its gateway">
</picture>

A machine is a microVM, booted by the vm-runner in its owner's runner pod.
Its Machine Disk keeps the home directory and system changes through sleep; memory and processes do not survive, so a wake is a fresh boot.
More: [vm-runner](architecture/vm-runner.md), [vm-storage](architecture/vm-storage.md), [vm-memory](architecture/vm-memory.md), [agent-images](architecture/agent-images.md), [agent-processes](architecture/agent-processes.md).

## How an agent is created and run

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/agent-create-and-run.dark.svg">
  <img src="diagrams/agent-create-and-run.light.svg" alt="Numbered steps: a person creates an agent at the api-server, which writes it to the Agent Store; the controller sees the change and asks the owner's runner for a machine; the machine says hello through its gateway and then receives its state and the chat">
</picture>

The api-server records what an Agent should be; the controller makes it so.
A booted machine says hello, and the api-server answers with everything the agent should have — its connections, skills and pending work — over the runtime channel.
More: [agent-lifecycle](architecture/agent-lifecycle.md), [runtime-delivery](architecture/runtime-delivery.md), [sessions](architecture/sessions.md), [schedules](architecture/schedules.md).

## How DAM connects to the outside

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/integrations.dark.svg">
  <img src="diagrams/integrations.light.svg" alt="The two doors: the browser, the CLI and satellites call the api-server, which opens its own connections to Slack, Telegram and token endpoints; the agent machine reaches model providers, GitHub, MCP servers and S3 storage only through its gateway">
</picture>

Nothing outside calls into the install: the api-server opens its own connections to Slack and Telegram, and satellites poll it.
More: [channels](architecture/channels.md), [cli](architecture/cli.md), [satellites](architecture/satellites.md), [github-connections](architecture/github-connections.md), [mcp-connections](architecture/mcp-connections.md).

## Every page

Each page is the authoritative, self-contained description of its subsystem.

- **Platform:** [platform-topology](architecture/platform-topology.md), [persistence](architecture/persistence.md), [budgets](architecture/budgets.md), [logging](architecture/logging.md), [observability](architecture/observability.md), [e2e](architecture/e2e.md).
- **Machines:** [vm-runner](architecture/vm-runner.md), [vm-host-runner](architecture/vm-host-runner.md) (Mac), [vm-image-cache](architecture/vm-image-cache.md), [vm-runner-upgrades](architecture/vm-runner-upgrades.md), [vm-storage](architecture/vm-storage.md), [vm-memory](architecture/vm-memory.md), [agent-images](architecture/agent-images.md).
- **Agents:** [agent-lifecycle](architecture/agent-lifecycle.md), [agent-processes](architecture/agent-processes.md), [sessions](architecture/sessions.md), [session-loading](architecture/session-loading.md), [agent-changes](architecture/agent-changes.md), [runtime-delivery](architecture/runtime-delivery.md), [schedules](architecture/schedules.md), [invocations](architecture/invocations.md), [environments](architecture/environments.md), [agent-editors](architecture/agent-editors.md), [assistant](architecture/assistant.md), [knowledge-bases](architecture/knowledge-bases.md).
- **Harness and models:** [harness-config](architecture/harness-config.md), [tool-approval](architecture/tool-approval.md), [profiles](architecture/profiles.md), [owner-model-catalog](architecture/owner-model-catalog.md), [provider-status](architecture/provider-status.md), [web-search-control](architecture/web-search-control.md).
- **Credentials and connections:** [security-and-credentials](architecture/security-and-credentials.md), [credential-gateway](architecture/credential-gateway.md), [connections](architecture/connections.md), [connection-presets](architecture/connection-presets.md), [github-connections](architecture/github-connections.md), [mcp-connections](architecture/mcp-connections.md).
- **Channels:** [channels](architecture/channels.md), [channel-turns](architecture/channel-turns.md), [channel-cards](architecture/channel-cards.md); Slack [outbound reach](architecture/slack-outbound-reach.md), [threads](architecture/slack-threads.md), [channel history](architecture/slack-channel-history.md), [edits](architecture/slack-edits.md), [commands](architecture/slack-commands.md), [DM bridge](architecture/slack-dm-bridge.md), [owner requests](architecture/slack-owner-requests.md), [companion apps](architecture/slack-companion-apps.md), [tokens](architecture/slack-tokens.md), [guarantees](architecture/slack-guarantees.md).
- **Clients:** [cli](architecture/cli.md), [satellites](architecture/satellites.md), [chat-view](architecture/chat-view.md), [chat-forms](architecture/chat-forms.md), [browser-panel](architecture/browser-panel.md), [home-feed](architecture/home-feed.md), [public-agent-page](architecture/public-agent-page.md), [agent-avatars](architecture/agent-avatars.md), [getting-started](architecture/getting-started.md), [features](architecture/features.md).
- **Skills and kits:** [skills](architecture/skills.md), [agent-skills](architecture/agent-skills.md), [starter-kits](architecture/starter-kits.md).
- **Work products:** [artifact-library](architecture/artifact-library.md), [case-studies](architecture/case-studies.md).
- **Usage and spend:** [usage-tracking](architecture/usage-tracking.md), [agent-telemetry](architecture/agent-telemetry.md), [metrics](architecture/metrics.md), [spend-limits](architecture/spend-limits.md).
- **Security practice:** [supply-chain](security/supply-chain.md), [code](security/code.md), [secrets](security/secrets.md), [gaps](security/gaps.md).

## Strategy

[Strategy](strategy.md) — what Platform is trying to be, apart from how the current system is built.
