# API keys

Last verified: 2026-12-03

An **API key** is a long-lived credential for a caller with no browser session: the `dam` CLI in a pipeline, a cron job, a Satellite's worker.
A key acts for its owner and carries what it may do.
A person makes one, and the platform issues one to an Agent that calls the platform as itself.
The api-server checks a key on every call, as it checks a sign-in.

## How it works

### What a key may do

What a caller may do is a list of **access entries**.
Each entry names an area of the API, an action in it, and a reach.
The areas are agents, credentials and satellites.
The actions are read, operate, manage and serve.
The reach is every Agent, or a list of them.
An entry that manages Agents may also name [Agent Permissions](agent-editors.md#agent-permissions), such as `schedules`.
It then stands for those permissions alone on the Agents it reaches, and covers no other need.

Entries add up, and each keeps its own reach.
A wider reach for one action never widens another.
Reading an area comes with operating or managing it.
Operating and managing are separate: a key that manages Agents does not run work in them.
A signed-in person holds every entry on every Agent.

### Two kinds of key

A **person's key** is made in Settings or with `dam auth token create`.
The person picks **scopes**, each the name of one area and action, and optionally the Agents the key is bound to.
The key then holds one entry for each scope, and the binding is the reach of every one.
A key that manages Agents or serves Satellites reaches every Agent, because that work spans the owner's Agents.

An **Agent's API key** belongs to one Agent, and a call made with it is that Agent's call.
Only the platform issues one, as the derived credential of the Agent's grant of the platform Connection ([grant-scopes](grant-scopes.md#the-platform-connection)).
It holds entries the platform writes, so each action can have its own reach.
A reach of such an entry may name a relation instead of a list: the key's own Agent, or the sub-agents that Agent created with its key.
The relation is resolved each time the key is checked, so a new sub-agent is in reach from the next request.
The key reads its own Agent, and operates and manages those sub-agents.
No person states entries: what an Agent's key may do follows its grant.

### Gates

Every procedure of the API sits behind a gate that names the area and action it needs.
Some gates also need the reach to be every Agent.
The gate refuses a caller with no entry that covers the need.
Otherwise the procedure runs bound to the reach of the covering entries.
Code behind the gate reads that binding and nothing else, so one call never mixes the reach of two actions.
The relays to an Agent ask whether the key operates that Agent: its live sockets, its runtime relay and its file routes.
A part of the API that names no area and action sees only the Agents that the key reaches for every action it holds.

A change to one Agent's own resource, such as a [Schedule](schedules.md) of it, names the Agent Permission it needs.
A caller that manages every Agent makes the change as before.
Any other caller needs an entry that names that permission for the Agent the change acts on.
Its call then runs bound to that one Agent.
The store of Schedules never reads a key.
Each query is handed the owner and the Agents in reach and carries both, so a call bound to one Agent matches no Schedule of another.

Two kinds of procedure are closed to every key.
Making and revoking keys needs an interactive sign-in, so a leaked key cannot make another.
Operator actions need the operator role, which only a sign-in carries.

### Sub-agents an Agent creates

An Agent creates a sub-agent with its own key, through the `dam` CLI in its machine.
It creates one with `dam agent create`, runs work in it with `dam run`, enters it with `dam ssh`, and deletes it with `dam agent delete`.
Creating and deleting need managing Agents, on the caller's reach.
A create by a key that does not reach every Agent makes a sub-agent of the key's own Agent.
A delete runs only on an Agent in the caller's reach.
Running work and entering go through the relays, which ask whether the key operates that Agent.

A sub-agent gets no more than its creator holds:

- It holds only Connections its creator holds, each with no more than the creator's scope.
- Its network requests fall under its creator's egress rules and approvals.
- Its model calls count for its creator's spend ([spend-limits](spend-limits.md)).
- It runs on the provider the create names, else on one of its creator's providers.
- It takes no secret of the owner's.

A sub-agent belongs to its creator for as long as it lives, and it creates no sub-agents of its own.
The platform deletes it once it has slept for its lifetime, which is a week unless the create asks for less.
Deleting an Agent deletes the sub-agents it created.
A sub-agent that the [sub-agent tools](invocations.md) launched, or an [Environment](environments.md), is removed by its own launch, and an Agent's key does not reach it.

### Lifetime

The plaintext of a key is shown once, and the platform keeps only its hash.
A key outlives its owner's sign-in, so the api-server asks the identity provider whether the owner may still act.
When the provider does not answer, the call fails as unavailable and retryable.
Every long-lived stream re-checks its key while it runs, and ends once the key is revoked or expired.
Deleting an Agent removes it from every key that names it, so a later Agent of the same name is not covered.
A key that belongs to the deleted Agent is revoked with it.

## Guarantees

- A key never makes or revokes a key, and never acts as an operator or an [Agent Editor](agent-editors.md).
- A wider reach for one action never widens another action.
- An entry that names Agent Permissions gives those permissions on its reach, and nothing else.
- Only the platform issues an Agent's key and writes its entries.
- An Agent's key reaches its own Agent and the sub-agents that Agent created with it, and no other Agent.
- A sub-agent never holds a Connection, a scope or an egress rule that its creator lacks.
- Sub-agents go one level deep, and none outlives its creator.
- A procedure never sees more Agents than the entries that cover its need reach.
- A revoked key loses its open streams at their next re-check.
- A key never covers an Agent created after the one it named was deleted.

## Related

- [security-and-credentials](security-and-credentials.md): identities and the trust model.
- [grant-scopes](grant-scopes.md): how an Agent gets a key of its own.
- [cli](cli.md): the client that uses a key.
- [agent-lifecycle](agent-lifecycle.md): create, sleep and delete of an Agent, and so of a sub-agent.
- [invocations](invocations.md): the sub-agent tools.
- [satellites](satellites.md): the workers a key serves.
