# Grant scopes

Last verified: 2026-12-02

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

### The platform Connection

A scoped grant of the [DAM Connection](connection-presets.md#platform-preset-this-install-itself) lets an Agent call the platform **as itself**.
Its derived credential is an [API key](api-keys.md) that belongs to that one Agent.
A call made with it is the Agent's call, and the security log names the Agent.
With it the Agent reads itself, and creates, runs and deletes sub-agents of its own ([api-keys](api-keys.md#sub-agents-an-agent-creates)).
It changes nothing else.

Every Agent with a harness holds the Connection this way from its create.
A grant made by any other path starts as itself too.
Only the owner, signed in, clears the scope, in the web app or with `dam connection scope`.
The Agent then acts **as its owner**, with the Connection's own key.
The agent the [assistant](assistant.md) creates acts as its owner from the start.

Only the platform issues an Agent's key, when the scope is set.
The owner sees it among their API keys, under the Agent's name, and can revoke it there.
Clearing the scope, revoking the grant, or deleting the Agent or the Connection revokes it.

### GitHub

A grant of a GitHub sign-in or App installation carries repositories and permissions as its scope.
Its derived credential is a token GitHub makes for that scope ([github-connections](github-connections.md#a-parent-granted-to-an-agent)).

### Children

A [sub-agent](invocations.md) or an [Environment](environments.md) that takes a Connection from its launcher takes the launcher's scope with it.
It gets a derived credential of its own, never the launcher's.
Its scoped grant is written once the child exists, with its credential, so the child never holds the Connection's own.

A child's grant keeps following its parent's scope.
Narrowing the parent's scope reaches every child that holds the Connection, and their children.
Widening never does: a child keeps the scope it has until the owner changes it.

## Guarantees

- A scoped grant never sends the Connection's own credential, also while its derived credential is not ready.
- A gateway gets one Secret for each granted Connection.
- A derived credential is never a Connection of its own, and no owner grants one.
- A scope exists only where the issuer of the credential enforces it.
- Only the platform issues an Agent's key, and it belongs to that Agent alone.
- A key never sets or clears a scope, so an Agent cannot widen its own reach.
- A child never gets more than its launcher's scope, and never the launcher's credential.
- Narrowing reaches children, and widening never does.

## Related

- [connections](connections.md): Connections, grants and tool access.
- [credential-gateway](credential-gateway.md): how the gateway adds a credential from its Secret.
- [connection-presets](connection-presets.md#platform-preset-this-install-itself): the platform's own Connection.
- [github-connections](github-connections.md): scopes on a GitHub sign-in or App installation.
- [invocations](invocations.md), [environments](environments.md): the children that take a launcher's Connections.
- [security-and-credentials](security-and-credentials.md): where a Connection's credential is stored.
