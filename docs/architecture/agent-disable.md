# Disable an Agent

Last verified: 2026-12-09

A **disabled** Agent is stopped, and nothing starts it until a person enables it again.
Disable is the one step that takes an Agent out of service, to park it or to stop it fast when something goes wrong.
The platform enforces it, not the Agent, so an Agent cannot undo its own disable.
Its definition, Schedules, channels, Sessions and disk stay as they are.

## How it works

### Who disables an Agent

A person who holds the Agent's `availability:manage` permission disables and enables it.
That is its owner, and an Agent Editor ([agent-editors](agent-editors.md)).
No role of an Agent includes it, so no Agent's key disables or enables one: a parent that wakes and stops its sub-agent never enables one a person disabled ([sub-agents](sub-agents.md)).
The web UI offers the action in the Agent actions menu, in the chat's agent menu and in the Agent's settings.
The CLI offers `dam agent disable` and `dam agent enable` ([CLI](cli.md)).

### What a disable writes

The api-server writes a disabled mark and a stop request on the Agent, in the same write.
The write also clears the Session and Invocation pins and makes the Agent's activity stale.
It records who disabled the Agent: "owner" for its owner, or an Agent Editor's email.
The controller then stops the machine exactly as for a Sleep ([agent-lifecycle](agent-lifecycle.md)).
The controller never reads the disabled mark itself.
No settle step clears this stop request, so it stands for as long as the mark does.

### Nothing starts it

Every path that would clear a stop request writes nothing while the mark is set.
That covers an explicit wake, a Schedule poke, a workspace retry and the settle step of a Sleep.
Each write carries the mark in its own condition, so a disable that lands in between is never undone.
An explicit wake answers with a *disabled* error.
A relay's wait for the Agent fails with the *stopped* error, which says that the Agent is disabled.

So no chat, terminal, Slack or Telegram message, Environment visit, connection event, Schedule fire or Invocation outcome starts it.
A channel tells its sender that the Agent is disabled and that its owner can enable it.

### Runs while it is disabled

A run that would have started while the Agent is disabled is dropped, not kept for later ([schedules](schedules.md)).
A recurring fire is skipped, the Schedule shows why, and the next occurrence is armed.
A one-time task due meanwhile is recorded missed.
A run asked for by hand is refused with the reason.
Spend and outage alerts leave a disabled Agent out.

### Enable

Enabling clears the mark, the name and the stop request in one write and leaves the activity stale.
The Agent stays stopped until its next use starts it.
Nothing needs to be set up again: its Schedules and channels work as before.

### In the web UI

The owner's sidebar leaves a disabled Agent out, and Home lists it under *Disabled*.
Its card stays as it is and only its avatar turns grey.
An Agent Editor's Home lists only their own Agents, so for them it stays in the sidebar under *Shared with me*, with the grey avatar.
A click on that row opens its chat but not its Sessions list, since the Sessions are on the stopped machine.
A sidebar narrowed to an Agent goes back to all agents when that Agent is disabled, for the same reason.
Its chat still opens, but without an input box.
In its place a bar says who disabled the Agent and when, with an *Enable* button.
The chat offers nothing that reads from the stopped machine: no file tree, browser, processes or Git Changes.
A Session of a disabled Agent does not open, because its transcript is on the machine.
Opening one, or disabling the Agent while one is open, shows the Agent's disabled chat instead.

## Guarantees

- A disabled Agent is never started, whatever asks; only an enable lifts it.
- A disable changes nothing about the Agent's set-up, Sessions or files.
- A run that falls while the Agent is disabled is dropped, never replayed after an enable.

## Related

- [agent-lifecycle](agent-lifecycle.md): wake, Sleep and the stop request a disable reuses.
- [schedules](schedules.md): how fires are held, skipped and recorded.
- [agent-editors](agent-editors.md): which permissions an editor holds.
- [channels](channels.md): how a channel reaches an Agent.
- [cli](cli.md): the commands that disable and enable an Agent.
