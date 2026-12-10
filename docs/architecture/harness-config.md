# Harness configuration

Last verified: 2026-12-10

**Harness configuration** is how an agent's harnesses get their model and settings.
Each session picks its harness, its model per turn, and settings such as mode and effort; the agent keeps defaults for sessions that pick nothing.
Inside the machine, `agent-runtime` keeps one **Model Catalog** of every model the agent may run, and a **Model Router** sends every model call to its provider.
The Config panel sets each harness's own defaults.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/harness-config-model-calls.dark.svg">
  <img src="../diagrams/harness-config-model-calls.light.svg" alt="The api-server sends each session's pair and settings to agent-runtime; every harness calls the Model Router, which picks the provider from the Model Catalog and sends the call out through the gateway">
</picture>

## How it works

### The Session Pair and its settings

A session runs on a **Session Pair**: a harness, a provider Connection and a model.
On a routed runtime the model is a qualified name, `<alias>/<upstream id>`, and the provider follows from it.
A session's harness is fixed when it starts; its model may change from one turn to the next.
To move to another harness, a person starts a new session.

A session may also pick the settings its harness offers, such as mode, effort, thinking level or prompt cache.
The choice belongs to that session alone and starts with its next turn.
The runtime keeps it in the session's metadata, beside the pair.
A session's [tool approval](tool-approval.md) lives in one of these settings, and no pair, profile or Config panel holds it.

A setting always holds a value: one nobody named runs on the harness's catalog default.
A setting the harness reads only when its process starts, such as Claude Code's prompt-cache lifetime, moves the session to a harness process started with that value.
The other sessions keep their process.
A mode the runtime derives, such as Claude Code starting in Auto mode, is the runtime's choice and never overwrites a mode someone picked.

### Defaults

An agent remembers one **chat default**, which preselects the next chat session.
It also keeps a **channel** pair, which Slack and Telegram turns run on, and a **scheduled** pair, which schedule fires run on; unset, they follow the chat default.
A chat's model pick saves the chat default, and [profiles](profiles.md) describe the slots these defaults hold.

With no model saved, a run takes the **automatic model**: the platform's preferred model for that harness on the agent's providers, else the first one listed.
It is never saved, and the pickers name it.
A saved model whose provider is gone also falls back to the automatic model.
Only an agent that holds no model provider fails the run for want of one.

Turns the platform starts on its own run on the chat default: kit setup, and the result of a satellite Job or sub-agent that no waiting session takes.
An agent from before per-session defaults has no saved pair.
The api-server converts its old default once, after its first `hello`, keeping a model a granted provider lists.
The owner is told on [Home](home-feed.md) when that changed a default, or when an agent has no provider.

### The pickers

Every model picker reads its list from the api-server's [owner catalog](owner-model-catalog.md), never from the agent, so a sleeping agent lists its models.
Before a session starts, a picker picks harness, model and provider in turn.
A provider the agent does not hold connects when it is picked.
Loading, unavailable and empty listings are shown as such, with a retry; a failed listing never falls back to a static list.

### The Model Catalog

`agent-runtime` keeps one Model Catalog per agent.
It lists every granted provider Connection's models under their qualified names, the alias fixed per preset ([connections](connections.md)).

The catalog is rebuilt on every change of the agent's environment, when a Connection's credential is replaced, and on a timer.
A failed listing keeps that Connection's last good list, marked unavailable, and never empties another's.
It also remembers in memory why it failed (a rejected or denied key, or an unreachable provider) until a listing succeeds; a catalog restored from disk remembers none.

A harness reads its model names and context windows only when it starts, so a new harness waits a bounded time until every granted Connection has a list.
A list kept from the previous boot counts, so a wake whose kept lists cover every Connection starts at once.
A Connection the wait gave up on holds no later harness until its own environment changes, so a key that never lists costs one wait, not one per change.

Each harness sees the models whose provider speaks one of its API dialects and supplies the harness's authentication and endpoint, so a subscription Connection is offered only to Claude Code.

Bedrock is the one **native Connection**.
The router lists no models for it, and only Claude Code and Pi run on it, in their own Bedrock mode.

### The Model Router

`agent-runtime` runs one Model Router per agent: a loopback listener that every harness process uses as its one model endpoint.
It passes calls through and never translates between dialects.
It resolves the call's model to a catalog entry, and sends the call to that entry's Connection only when the Connection serves the call's dialect.
Otherwise it refuses the call with the reason.

The router owns upstream auth.
It drops the harness's credential headers and sets the target Connection's placeholder, which the [credential gateway](credential-gateway.md) replaces with the real key.
The router never holds a secret.

The router books each call to the session it belongs to, from what each harness stamps on its calls.
It stamps the call with that session for the gateway's spend [meter](spend-limits.md).
Booking never picks the model.
The router retries no failed call, since a second call is a second bill.
It resends only a call refused for content it can drop, such as an image.
An upstream error names the provider, model and harness where it failed.

Claude Code sends some calls on its own tier slots, such as titles, summaries and subagents.
The router moves such a **side call** to the session's provider, so a session moved to another provider does not keep calling the one it left.
A turn of the main conversation always runs on the model the session was given.

A session's **subagent model** reaches the harness's own subagents, and a platform sub-agent the session spawns follows the session's platform sub-agent settings ([invocations](invocations.md)).

A prompt or a call on a model whose provider failed to list is refused at once, unless that listing still holds the model.
The refusal names what to fix: a rejected key, a key the provider will not let list, or a provider it could not reach, then asks for the send again.
A provider it could not reach is not held against a prompt while a boot or an env change still lists.
The refusal nudges the catalog, at most once per window.

### Preferred models

The platform's **preferred models** are one ordered list per role: work, and the auto-mode classifier.
The list decides only where nothing a person chose does.
It never changes an agent that already runs or a model someone saved.
A harness's own models come first where a granted provider serves them, then a model every install serves.
A model matches by family, version and variant, so an older version never stands in for the one the list names.

### The Config panel

The Config panel sets the defaults each carried harness keeps for all its sessions; it shows no model.
A change fires one `harness-config` event over the [runtime channel](runtime-delivery.md) for that harness.
`agent-runtime` writes the mapped keys into that harness's own config file once, and never asserts them again.
So the file stays the owner's to edit, by hand or in the Files panel.

A harness reads its file only when it starts, so a write recycles that harness's processes.
An idle process goes at once, and a busy one after its work drains.
A driver may also name a spawned child's settings, which reach the child before its first turn.
A write that fails is reported back, and fails a spawn that depends on it.

The panel reads the current values live from the config file.
While the agent is stopped, it shows a **snapshot** of the last known values.
A snapshot says when it was taken and whether the agent confirmed it.
It is display state and is never written back to the harness.

## Guarantees

- A session's settings belong to that session alone, and changing one never recycles a harness process other sessions share.
- The Model Router never holds a secret; the gateway adds every provider's credential.
- The router sends a call only to a Connection that serves the call's dialect.
- The preferred model list never changes a model someone saved or an agent that already runs.
- A failed listing never empties another Connection's models, and never erases a list established earlier.
- The platform writes a harness's config file only on a person's or driver's change, so a hand-edit stands.
- A snapshot is never written back to a harness.

## Related

- [tool-approval](tool-approval.md): the one session setting no pair holds.
- [profiles](profiles.md): named pairs and the slots the defaults hold.
- [owner-model-catalog](owner-model-catalog.md): the model list every picker reads.
- [sessions](sessions.md): Harness Leases and how a session's model is applied.
- [runtime-delivery](runtime-delivery.md): how the `harness-config` event is delivered.
- [credential-gateway](credential-gateway.md): where the provider's key is added.
- [spend-limits](spend-limits.md): the meter the router's stamp feeds.
