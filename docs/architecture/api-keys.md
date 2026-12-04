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
An entry on agents may also name Agent Permissions, the list [Agent Editors](agent-editors.md) are given from.
It then gives its action for those permissions alone, and only where one Agent is acted on and one of them is declared.
A procedure declares its permission, and so does a relay or a route to one Agent whose calls all need the same one.
Across Agents such an entry gives nothing.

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
Only the platform issues one, as the derived credential of the Agent's grant of the DAM Connection ([grant-scopes](grant-scopes.md#the-dam-connection)).
It holds entries the platform writes, so each action can have its own reach.
Its entries read its own Agent and manage that Agent's schedules and [sub-agents](sub-agents.md), with the Agent Permissions `schedules` and `subAgents`.
They also read the sub-agents that belong to the Agent, operate them with `sessions` and `terminal` alone, and delete them.
Operating a sub-agent whole would also answer its approvals and give it a Satellite, and those stay with the owner.
They name each reach by its relation to the Agent: `self` is the Agent, and `subAgents` the sub-agents it has.
Each use of the key works those reaches out again, so the platform writes the same entries for every Agent.
An entry that reaches no Agent, as before the first sub-agent, never narrows what the other entries reach.
A key keeps the entries it was issued with, so a change to them comes with a migration that gives the new entries to the keys already issued.
Admission lets such a key reach the API and the routes to one Agent.
Every other address, such as a sign-in flow, an upload or a report, decides by its owner alone, so admission refuses the key there.
An act in the owner's own name, such as accepting the Terms of Use, is refused to it.
No person states entries: what an Agent's key may do follows its grant.

### Gates

Every procedure of the API declares its rule: the gate it sits behind, and whether it acts on one Agent.
A gate names the area and action it needs, and some gates also need the reach to be every Agent.
The gate refuses a caller with no entry that covers the need.
Otherwise the procedure runs bound to the reach of the covering entries.
Code behind the gate reads that binding and nothing else, so one call never mixes the reach of two actions.
A procedure that acts on one Agent names it in its input, or names a record of it, such as a schedule.
One check, made before the procedure runs, refuses a caller whose reach does not hold that Agent.
The schedule writes, making a sub-agent and deleting an Agent manage Agents without needing every Agent, so an Agent's key makes them where its entries reach.
What it creates counts as the Agent's, under the limits on what an Agent schedules for itself.
A test fails when a procedure declares no rule or enforces another gate than it declares, and a file in the tests lists every rule.
The store of schedules takes the caller's owner and reach with every query, so a read or a change by id finds no schedule of an Agent outside the reach.
The relays to an Agent ask whether the key operates that Agent: its live sockets, its runtime relay and its file routes.
A relay that carries the calls of one permission asks with it, and the route to the runtime asks for each procedure a request names.
The socket of the runtime's whole API and the file routes answer only a key that operates the Agent whole.
A part of the API that names no area and action sees only the Agents that every entry of the key reaches.

Two kinds of procedure are closed to every key.
Making and revoking keys needs an interactive sign-in, so a leaked key cannot make another.
Operator actions need the operator role, which only a sign-in carries.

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
- Only the platform issues an Agent's key and writes its entries.
- An Agent's key reaches only addresses that answer it by a declared rule or by asking whether it operates the Agent.
- A procedure never sees more Agents than the entries that cover its need reach.
- A revoked key loses its open streams at their next re-check.
- A key never covers an Agent created after the one it named was deleted.

## Related

- [security-and-credentials](security-and-credentials.md): identities and the trust model.
- [grant-scopes](grant-scopes.md): how an Agent gets a key of its own.
- [sub-agents](sub-agents.md): what an Agent's key does with the sub-agents of its Agent.
- [cli](cli.md): the client that uses a key.
- [satellites](satellites.md): the workers a key serves.
