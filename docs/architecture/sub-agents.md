# Sub-agents

Last verified: 2026-12-03

A **sub-agent** is an Agent that belongs to another Agent, its **parent**, and does work the parent hands it.
The parent makes it, gives it work, enters it and deletes it with the `dam` CLI, calling the platform with its own [API key](api-keys.md).
The owner of the parent owns the sub-agent too, and sees it among their Agents.
The targets the sub-agent tools spawn are launched another way ([invocations](invocations.md)).

## How it works

### Making one

The parent runs `dam agent create <name> --sub-agent-of "$PLATFORM_AGENT_ID"`, since inside an Agent that variable holds its own id.
The CLI calls one procedure, which acts on the parent and needs the Agent Permission `subAgents` on it.
The agents service then decides what the sub-agent gets, whatever the create asks for:

- **Connections**: only ones its parent holds, each copied once with no more than the parent's scope.
  A create that names a Connection the parent does not hold is refused before anything is made.
- **Provider**: the one the create names, else the first of the parent's providers that runs its harness.
  It never falls back to an owner's default that the parent does not hold.
- **Network**: no egress identity of its own, so its requests fall under its parent's rules.
- **Spend**: its model calls count for its parent, and a limit on the parent holds it too.
- **Lifetime**: it is Sweepable, so the Agent Sweep deletes it once it has slept a week, or sooner when the create asks.

Sub-agents go one level deep: a parent that is itself a child of any kind, an Environment included, is refused.

### Working with one

The parent's key reads the sub-agents that belong to it, and operates them with the Agent Permissions `sessions` and `terminal` alone.
`dam run` gives one work through its session relay, and `dam ssh connect` runs a command in it through its SSH relay.
`dam file` reads and writes its files.
Each of those routes declares the permission it needs and asks whether the key operates the sub-agent with it.
The key may delete a sub-agent of its Agent, and changes none of its settings.
It gives a sub-agent no Connection or Satellite, and answers none of its approvals: those stay with the owner.
Which sub-agents belong to the parent is read each time the key is used, so one made later is in reach at once.

### Its launch chain

A sub-agent has no [Invocation](invocations.md), so the link from it to its parent is the record that it belongs to the parent.
The root of its launch chain is its parent's root, which decides its network rules and whose spend it counts for.

### Deleting one

Its owner or its parent deletes it as any Agent is deleted ([agent-lifecycle](agent-lifecycle.md)).
Deleting the parent deletes its sub-agents too, as the platform, so none outlives the Agent it worked for.

## Guarantees

- A sub-agent never holds a Connection or a provider its parent does not hold.
- A parent never gives its sub-agent a Connection, a Satellite or an approval after the create.
- A sub-agent never makes sub-agents of its own.
- An Agent's key reaches the sub-agents of its own Agent alone, and no other Agent's.
- No sub-agent outlives its parent.

## Related

- [api-keys](api-keys.md): the entries an Agent's key holds.
- [grant-scopes](grant-scopes.md): how a child takes a Connection from its parent.
- [invocations](invocations.md): the targets the sub-agent tools spawn.
- [agent-lifecycle](agent-lifecycle.md): the Agent Sweep.
