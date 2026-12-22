# Grant scopes

Last verified: 2026-12-22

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
Each route of the gateway also tells the [egress check](security-and-credentials.md#the-egress-gate) which Connection credentials it injects, each by its Secret's key.
The check refuses a request whose credential is not the one the grant names at that moment, so a gateway not yet rendered again never sends a stale one.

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
Neither is allowed while the Agent has Agent Editors or is a [Restricted Agent](restricted-agents.md#who-acts-on-it), and an Agent that acts as its owner takes none ([agent-editors](agent-editors.md#an-agent-that-acts-as-its-owner)).
A grant without the Agent's own scope or key counts as acting as its owner, a grant from before scopes included.

The platform issues this key when the scope is set.
The owner sees it among their API keys, as a key that acts as the Agent, and can revoke it there.
Clearing the scope, revoking the grant, or deleting the Agent or the Connection revokes it.

### The switches of the Agent's key

The grant lists what the owner grants that key, as one list of switches, the way an OAuth grant lists its scopes.
A switch turns on one permission of the `agent` or `parentAgent` role, in plain words: seven on the Agent itself and eight on its sub-agents.
The skills switch also turns on publishing a skill.
The sub-agent sessions switch also turns on renaming and messaging their Sessions and asking the owner for their secrets and network rules.
Whoever may prompt a sub-agent could already have it do those.
Every permission of the two roles that changes something has a switch; reading has none and is always on.
The owner changes the list in the Agent's Connections in the web app, or with `dam connection scope <connection> --agent <agent> --switch-off <switch>`.
In the web app the sub-agent switches are greyed out while "Create and delete sub-agents" is off.

A new grant lists every switch but "Create and delete sub-agents" and "Manage its Apps", since each starts a machine.
The owner turns them on for an Agent that needs them.
An App is a sub-agent made under a permission of its own, so it has its own switch.
The sub-agent switches are listed from the start, so turning sub-agents on gives the usual set at once.
The grants that existed before the switches list every one but those two, and keep each where their Agent uses it.
"Create and delete sub-agents" stays on a grant whose Agent has a sub-agent other than an App, and "Manage its Apps" on one whose Agent has an App.
So no Agent lost a sub-agent or an App it used, and its owner can turn the switch off as usual.
A switch added to the platform later is in no grant until its owner ticks it.
Two came later with what a platform tool gave every Agent: renaming and messaging its own Sessions, and asking its owner for a secret or a network rule.
The grants and keys that existed then were given them, so no Agent lost what its tools did.
The key stores the permissions of the listed switches, under the same id and token, so a change leaves the gateway as it is.
On each call it holds those and every read of its two roles, and nothing else.
The service refuses a list that names anything but a switch.
A change of the list decides every open machine link again, as revoking a key does.

### GitHub

A grant of a GitHub sign-in or App installation carries repositories and permissions as its scope.
Its derived credential is a token GitHub makes for that scope ([github-connections](github-connections.md#a-parent-granted-to-an-agent)).

### Sub-agents

A [sub-agent](sub-agents.md), an [App](apps.md) included, holds a Connection as its parent holds it ([granting](granting.md#a-connection)).
Its grant has no scope of its own: it is read with its parent's scope and names the token for that scope.
So a change of the parent's scope holds for the sub-agent at once, and its gateway is rendered again.
Where the controller reads Agent objects and no database, the sub-agent's object names its parent for such a Connection and no credential.
At each render the controller reads the parent's object and sends what the parent's own grant names, or nothing when the parent holds none.
A change of the parent's object renders its sub-agents' gateways again.
On the DAM Connection a sub-agent always acts as itself, also when its parent acts as its owner.
Its grant lists the switches of every new grant, whatever its parent's lists.
Owner access never passes to a sub-agent, and the owner cannot give it to one.
Its grants are written before the sub-agent itself, so the sub-agent never holds the Connection's own credential, and its gateway is built once.

## Guarantees

- A scoped grant never sends the Connection's own credential, also while its derived credential is not ready.
- A gateway gets one Secret for each granted Connection.
- A credential goes out only while the Agent's grant names it.
- A derived credential is never a Connection of its own, and no owner grants one.
- A scope exists only where the issuer of the credential enforces it.
- Only the platform issues a grant's derived key, and it belongs to that Agent alone.
- A key never sets or clears a scope.
- An Agent's own key acts only inside the `agent` role on itself and the `parentAgent` role on its sub-agents.
- An Agent's own key never holds a switch its grant does not list.
- An Agent with Agent Editors never acts as its owner.
- A sub-agent never reaches more than its parent's scope, and never has its owner's access to the platform.

## Related

- [connections](connections.md): Connections, grants and tool access.
- [credential-gateway](credential-gateway.md): how the gateway adds a credential from its Secret.
- [connection-presets](connection-presets.md#platform-preset-this-install-itself): the DAM Connection.
- [github-connections](github-connections.md): scopes on a GitHub sign-in or App installation.
- [sub-agents](sub-agents.md), [Apps](apps.md): the sub-agents that take a parent's Connections.
- [security-and-credentials](security-and-credentials.md): where a Connection's credential is stored.
