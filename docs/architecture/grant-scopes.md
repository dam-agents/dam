# Grant scopes

Last verified: 2026-12-07

A **grant** gives one Agent one [Connection](connections.md).
A grant may carry a **scope**: what this Agent reaches through the Connection, which is less than the Connection's own credential reaches.
For a scoped grant the Connection makes a **Derived Credential** for that scope, and the Agent's gateway sends that one.
So one Connection serves several Agents, each with its own reach.

## How it works

### Scope and derived credential

A grant with no scope uses the Connection's own credential.
A scoped grant names a derived credential, which the Connection made from its own credential for that scope.
The derived credential belongs to its Connection and is recorded with it.
Its value sits in a Secret of its own.
The owner sets the scope, and never sees, names or grants a derived credential.

Tool access is the scope of an MCP grant.
The gateway enforces it itself, so it needs no derived credential ([connections](connections.md#tool-access)).

### At the gateway

A granted Connection gives an Agent's gateway exactly one Secret.
For a scoped grant it is the Secret of the derived credential, and otherwise the Connection's own.
The controller mounts it on the gateway pod as it mounts every credential ([credential-gateway](credential-gateway.md)).
The agent holds the same placeholder either way.
A change of a grant's derived credential renders that Agent's gateway again, as a change of its grants does.

### What a scope rests on

A scope narrows nothing by itself.
It holds because the derived credential is a separate credential, which its issuer made for that scope and enforces.
A Connection whose provider offers no such credential is granted whole.
What an Agent does with it is then limited where the platform enforces: tool access and egress rules.

### The DAM Connection

A scoped grant of the [DAM Connection](connection-presets.md#platform-preset-this-install-itself) lets an Agent call the platform **as itself**.
Its derived credential is an API key that belongs to that one Agent.
A call made with it is the Agent's call, and the security log names the Agent.
The one place that admits a request lets such a key reach only the procedures of the API.

What the key may do there is two lists of **key scopes**: on its own Agent, and on the sub-agents that belong to it.
A key scope names a thing and what is done with it, such as `agent:read` or `schedules:manage`; managing a thing includes reading it.
A procedure that acts on one Agent names the key scope it needs ([agent-editors](agent-editors.md#how-a-call-is-answered)).
It lets the key through when the Agent the call names is the key's own Agent, or a sub-agent of it, and the list for that Agent holds the scope.
No Agent is recorded as the sub-agent of another for this check yet, so the second list reaches no Agent.
A call that names no Agent refuses the key.
The procedure then runs bound to that one Agent.
Every procedure on the owner's account refuses the key, whatever its lists hold.
The key the platform issues holds the same two lists for every Agent: it reads its own Agent and manages that Agent's schedules, and holds nothing on sub-agents.
An owner can make a key of the same kind for one Agent, and picks its two lists.

An Agent holds its key, and whatever makes the Agent act can use it.
So a call made with an Agent key never lets any Agent reach more than it could.
One table lists every key scope, and each row gives an Agent key one word for its own Agent and one for its sub-agents: never, reads or changes.
A row says never until every procedure behind the scope was read, and such a scope refuses an Agent key whatever its lists name.
A key scope that only reads the Agent a call names is answered by a read alone.
On its own Agent a key may also manage schedules, artifacts, skills and Environments, which the Agent's own platform tools already change.
On a sub-agent it may manage schedules and delete the sub-agent, and it never deletes its own Agent.
Its artifact changes are judged as a key's, never as the app's Share dialog.
Connections, hosts, approvals, secrets, Satellites, spend limits, settings, channels, who may open an Environment, creating sub-agents, and starting or disabling an Agent stay with the owner.
The service that writes a grant also refuses, by itself, a Connection that the key's own Agent does not hold.

Every Agent with a harness holds the DAM Connection as itself from its create.
A grant made by any other path starts as itself too.
Only the owner, signed in, clears the scope, with `dam connection scope`; the web app offers no way to.
The Agent then acts **as its owner**, with the Connection's own key.
The agent the [assistant](assistant.md) creates acts as its owner from the start.

Only the platform issues an Agent's key, when the scope is set.
The owner sees it among their API keys, marked with the Agent's id, and can revoke it there.
Clearing the scope, revoking the grant, or deleting the Agent or the Connection revokes it.

### GitHub

A grant of a GitHub sign-in or App installation carries repositories and permissions as its scope.
Its derived credential is a token GitHub makes for that scope ([github-connections](github-connections.md#a-parent-granted-to-an-agent)).

### Children

A [sub-agent](invocations.md) or an [Environment](environments.md) that takes a Connection from its parent takes the parent's scope with it.
It gets a derived credential of its own, never the parent's.
On the DAM Connection a child always acts as itself, also when its parent acts as its owner.
Owner access never passes to a child, and the owner cannot give it to one.
Its scoped grant is written once the child exists, with its credential, so the child never holds the Connection's own.

A child's grant keeps following its parent's scope.
Narrowing the parent's scope reaches every child that holds the Connection, and their children.
Widening never does.

## Guarantees

- A scoped grant never sends the Connection's own credential, also while its derived credential is not ready.
- A gateway gets one Secret for each granted Connection.
- A derived credential is never a Connection of its own, and no owner grants one.
- A scope exists only where the issuer of the credential enforces it.
- Only the platform issues an Agent's key, and it belongs to that Agent alone.
- A key never sets or clears a scope.
- An Agent key does only what its two lists hold, on its own Agent and its sub-agents, and reaches no other address.
- A procedure on the owner's account refuses an Agent key.
- A key scope whose row says never for a list refuses that list, whatever it names.
- An Agent key never deletes its own Agent.
- No call made with an Agent key gives an Agent a Connection.
- A child never gets more than its parent's scope, never the parent's credential, and never its owner's access to the platform.
- Narrowing reaches children, and widening never does.

## Related

- [connections](connections.md): Connections, grants and tool access.
- [credential-gateway](credential-gateway.md): how the gateway adds a credential from its Secret.
- [connection-presets](connection-presets.md#platform-preset-this-install-itself): the DAM Connection.
- [github-connections](github-connections.md): scopes on a GitHub sign-in or App installation.
- [invocations](invocations.md), [environments](environments.md): the children that take a parent's Connections.
- [security-and-credentials](security-and-credentials.md): where a Connection's credential is stored.
