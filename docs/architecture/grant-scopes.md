# Grant scopes

Last verified: 2026-12-11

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

A **channel limit** narrows a grant in the same way, on a column of its own, so neither a scope change nor a tool access change lifts it.
It names the Slack channels the Agent may read through a grant of a Slack Account ([connections](connections.md#channel-limit)).
Only a person signed in sets or changes a limit.
Only a person signed in gives a Slack Connection at all ([granting](granting.md#a-slack-connection)).
So any key may revoke a limited grant, or delete its Agent or its Connection: no key gives the Account again without the limit.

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
It holds what the `agent` role gives on the Agent and the `parentAgent` role on its sub-agents ([access](access.md#api-keys)).

Every Agent with a harness holds the Connection this way from its create.
A grant made by any other path starts as itself too.
Only the owner, signed in, clears the scope, with `dam connection scope`; the web app offers no way to.
The Agent then acts **as its owner**, with the Connection's own key.
The agent the [assistant](assistant.md) creates acts as its owner from the start.
Neither is allowed while the Agent has Agent Editors, and an Agent that acts as its owner takes none ([agent-editors](agent-editors.md#an-agent-that-acts-as-its-owner)).
A grant without the Agent's own scope or key counts as acting as its owner, a grant from before scopes included.

The platform issues this key when the scope is set.
The owner sees it among their API keys, as a key that acts as the Agent, and can revoke it there.
Clearing the scope, revoking the grant, or deleting the Agent or the Connection revokes it.

### Narrowing the Agent's key

The owner narrows that key on the grant: in the Agent's Connections in the web app, or with `dam connection scope <connection> --agent <agent> --switch-off <switch>`.
A switch turns on one permission of the `agent` or `parentAgent` role, in plain words: five on the Agent itself and eight on its sub-agents.
Every permission of the two roles that changes something has a switch; reading has none and is always on.
In the web app the sub-agent switches are greyed out while "Create and delete sub-agents" is off.

The grant keeps the narrowing: the permissions of the switches turned on, and of those turned off.
The key keeps a copy of those turned on, under the same id and token, so the gateway changes nothing.
On each call it holds them, the read of each switch turned off, and everything of its roles no switch covers.
A grant with every switch on is not narrowed, and its key grows with the roles.
A narrowed grant keeps its lists when a role grows: a new switch shows as new and stays off until the owner turns it on.
The service refuses a narrowing that names anything but a switch's permission.
Narrowing a key decides every open machine link again, as revoking one does.

### GitHub

A grant of a GitHub sign-in or App installation carries repositories and permissions as its scope.
Its derived credential is a token GitHub makes for that scope ([github-connections](github-connections.md#a-parent-granted-to-an-agent)).

### Sub-agents

A [sub-agent](sub-agents.md), an [App](apps.md) included, that takes a Connection from its parent takes the parent's scope with it.
It gets a derived credential of its own, never the parent's.
On the DAM Connection a sub-agent always acts as itself, also when its parent acts as its owner, and its key is never narrowed by its parent's narrowing.
Owner access never passes to a sub-agent, and the owner cannot give it to one.
Its scoped grant is written with its credential before the sub-agent itself, so the sub-agent never holds the Connection's own, and its gateway is built once.

A sub-agent takes the scope once, when the Connection is granted, and keeps it ([granting](granting.md)).
A later change of the parent's scope does not reach it.

## Guarantees

- A scoped grant never sends the Connection's own credential, also while its derived credential is not ready.
- A gateway gets one Secret for each granted Connection.
- A derived credential is never a Connection of its own, and no owner grants one.
- A scope exists only where the issuer of the credential enforces it.
- Only the platform issues a grant's derived key, and it belongs to that Agent alone.
- A key never sets or clears a scope.
- An Agent's own key acts only inside the `agent` role on itself and the `parentAgent` role on its sub-agents.
- A narrowed key never holds a switch its owner turned off, nor one added after the owner chose.
- An Agent with Agent Editors never acts as its owner.
- A sub-agent never gets more than its parent's scope, never the parent's credential, and never its owner's access to the platform.

## Related

- [connections](connections.md): Connections, grants and tool access.
- [credential-gateway](credential-gateway.md): how the gateway adds a credential from its Secret.
- [connection-presets](connection-presets.md#platform-preset-this-install-itself): the DAM Connection.
- [github-connections](github-connections.md): scopes on a GitHub sign-in or App installation.
- [sub-agents](sub-agents.md), [Apps](apps.md): the sub-agents that take a parent's Connections.
- [security-and-credentials](security-and-credentials.md): where a Connection's credential is stored.
