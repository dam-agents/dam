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
No shipped template sets any other scope yet.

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

## Guarantees

- A scoped grant never sends the Connection's own credential, also while its derived credential is not ready.
- A gateway gets one Secret for each granted Connection.
- A derived credential is never a Connection of its own, and no owner grants one.
- A scope exists only where the issuer of the credential enforces it.

## Related

- [connections](connections.md): Connections, grants and tool access.
- [credential-gateway](credential-gateway.md): how the gateway adds a credential from its Secret.
- [security-and-credentials](security-and-credentials.md): where a Connection's credential is stored.
