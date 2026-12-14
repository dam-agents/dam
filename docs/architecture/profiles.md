# Profiles

Last verified: 2026-12-10

A **profile** is an owner's named choice of harness, provider template, model, subagent and settings, usable on all their agents.
It names a kind of provider, not one Connection, so it runs on whichever Connection of that template the agent holds.
Owners save profiles from a chat's model picker, or make them with New profile in Settings › Providers › Profiles.
Chats, channels and schedules then follow a profile, so one edit reaches all of them.

## How it works

### Making and picking a profile

A chat's model picker saves its pick as a profile, or updates the profile the pick came from.
Settings lists every profile, and a row opens the same picker on its Custom selection.
That picker lists models from the [owner catalog](owner-model-catalog.md).
Every list of profiles shows the most used first, then sorts by name.

Custom selection is one screen wherever a pick is made: a chat's primary model, a channel's, a schedule's, and a profile in Settings.
None of them holds a tool approval ([tool approval](tool-approval.md)).
A running chat's primary offers only the profiles on the session's harness, since a running session keeps its harness.

### Two slots: primary and subagent

The chat default, each Slack and Telegram channel, and each schedule hold the same two slots: a primary model and a subagent.
Each slot holds either a profile reference or values of its own, never both.
A subagent is a model and the provider it runs on, set under **More options**.
**Same as agent** leaves the subagent to the harness.
An empty subagent slot follows the primary's profile, and with no profile behind it lets the harness pick.

The api-server resolves a profile reference into the pair the runtime is sent.
So an edit of the profile reaches every later run that follows it.
A session that picked its own model keeps its pick ([harness configuration](harness-config.md)).
An interactive page keeps the same two slots for the sessions its prompts open ([a page's model](interactive-pages.md#a-pages-model)).

### Chat default, channels and schedules

An agent's Providers, Channels and Schedules pages pick its chat default, its channel pair and its scheduled pair with the same picker.
Only the chat default keeps a profile reference.
A profile picked on the Channels or Schedules page is stored as its values, so a later edit of the profile does not reach it.
The channel and scheduled pickers lead with **Use agent default**, which clears their own pair so they follow the chat default.
Picking a profile grants its provider to the agent.

### The profile's subagent

A profile's subagent sets the model and effort of the harness's own subagents, in every slot that follows the profile.
A slot with a subagent pick of its own never takes the profile's.
The harness's subagents take the pick only where its model runs on the session's own provider and the harness offers the setting.
Otherwise the run goes on without it, and the harness picks.

### The default for new agents

Each owner has one **default for new agents**, picked in Settings › Providers.
It is a profile, or values of its own: a harness, one of the owner's provider Connections and a model.
A new agent's chat default starts from it.
From then on the agent's own chat default decides, and nothing reads the owner's default at run time.
New profile also opens on it, so a profile made without a reason of its own runs what a new agent runs.

While the owner picked nothing, the **base default** applies: Pi on the owner's shared CurveBender Connection, with its work model.
It exists only where the install serves the shared CurveBender and its catalog has Pi.
Elsewhere a new agent boots the install's default harness on the first provider in its order, and its first `hello` converts its chat default.

A new agent on the default template takes the default's harness, unless its create names a harness.
It is granted the default's provider alone, in place of the harness's provider order.
A create that names another provider, or its own model, is left out of the default ([agent-lifecycle](agent-lifecycle.md#create)).
The chat default exists before the agent's first `hello`, so a starter kit's onboarding turn has a model to run on.
A create that names no provider answers which one it granted and what chose it, and the CLI prints that.

## Guarantees

- A profile runs only on a Connection of its own provider template, never on a rival Connection of the same alias.
- A slot holds a profile reference or values of its own, never both.
- An edit that no agent using the profile can run is put back, and the revert never undoes a newer edit.
- A profile in use cannot be deleted, and the refusal names what uses it.
- No profile is a default and none is made for an owner, so every profile not in use can be deleted.
- A deleted profile picked as the default for new agents takes the pick with it.

## Related

- [harness-config](harness-config.md): session settings and how a pair reaches the runtime.
- [owner-model-catalog](owner-model-catalog.md): the models a profile picker lists.
- [tool-approval](tool-approval.md): the one setting no profile holds.
- [agent-lifecycle](agent-lifecycle.md#create): how a create picks its provider.
