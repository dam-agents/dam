# Giving to a sub-agent

Last verified: 2026-12-09

An Agent **gives** its own [sub-agents](sub-agents.md) Connections it holds itself, and takes Connections from them, with the `dam` CLI and its own key.
A gift is never wider than what its giver holds at that moment.
Only the owner, signed in, gives a sub-agent more.

## How it works

### Who gives

The `parentAgent` role includes `connections:manage`, so an Agent changes the Connections of its sub-agents ([access](access.md)).
The `agent` role does not, so no Agent changes its own.
The permission alone gives no reach.
The service that writes an Agent's grants holds every set to a **bound**, whoever calls it:

- an Agent that acts is bounded by its own grants, whichever Agent it names;
- a person's API key is bounded by the grants of the sub-agent's parent, and by nothing on an Agent with no parent;
- a person signed in is bounded by nothing.

So text an Agent reads, or a key it holds, never gives a sub-agent what its parent does not hold.

### What a gift carries

A bounded set adds only Connections the bounding Agent holds.
One Connection it does not hold refuses the whole set, and the refusal names that Agent and that Connection.
The set is checked before any credential is made for it, and again under the grant lock, where it is written.
Each new grant is written with the bounding Agent's scope and tool access, read under that lock and never taken from the caller ([grant-scopes](grant-scopes.md)).
The sub-agent gets a derived credential of its own.
A set prepared for a scope its giver no longer has is refused as stale.

Two Connections are not passed on as their giver holds them:

- the platform's own Connection is given as the sub-agent itself, also when its giver acts as its owner;
- a grant limited to some Slack channels is the owner's to give, because nothing would hold the sub-agent to that limit.

The hourly job that hands the platform's Connection to Agents of the account skips a sub-agent.

### The hosts a Connection brings

A Connection brings a network rule for each of its hosts ([connections](connections.md#contributions-and-rails)).
On a bounded gift, a host is written only where the bounding Agent's own rules let through every request to it at that moment.
A wildcard host is never written this way.
A host left out is recorded as **kept out**, so no later change of the sub-agent's Connections writes it.
The owner adds that rule.

The same record keeps out a host a person removed from any Agent's rules.
A later change of that Agent's Connections does not write it again.
A rule the platform withdraws itself leaves no record, so the host returns with its Connection.
One change of an Agent's rules is one transaction.

### Taking back

An Agent takes any Connection from its sub-agent, whoever gave it: taking only narrows what the sub-agent reaches.
Nothing records who gave a grant.
The one refusal is a sub-agent's last model provider.
Only a person signed in removes a grant limited to some Slack channels, as on every Agent.
A person's API key takes any Connection, as before.

What a sub-agent was given is its own.
A parent that later loses a Connection, a scope or a host does not take it from its sub-agents.

### With the CLI

`dam connection grant <sub-agent> --connection <name>` gives, and `dam connection revoke` takes back.
Each sends only the change, so the Connections the caller does not name stay as they are.
With an Agent's key the list of the owner's Connections is refused.
A name is then read among the Connections the parent holds when giving, and among the sub-agent's when taking back.

## Guarantees

- An Agent never adds a Connection to itself, its parent, a sibling or an Agent of the account.
- A sub-agent never gets, through its parent or through an API key, a Connection its parent does not hold at that moment.
- A grant a parent gives never has a wider scope or looser tool access than the parent's own.
- A sub-agent never acts as its owner on the platform.
- A gift never writes a rule for a host its giver does not fully reach.
- A refused set writes no grant and makes no credential.
- A test holds the closed list of calls `connections:manage` opens, so a new call fails the build until a person reads it.

## Known limits

- A parent takes from its sub-agent what the owner gave it there, and the owner must give it again.
- A host comes whole or not at all: a giver that reaches part of a host gives none of it.
- A gift is checked once, when it is written, so a sub-agent keeps what its parent later loses.
- An Agent gives no network rule and no spend limit yet.

## Related

- [sub-agents](sub-agents.md): the parent record, and what a new sub-agent holds
- [access](access.md): the roles and the one decision
- [grant-scopes](grant-scopes.md): a grant's scope and its derived credential
- [connections](connections.md): Connections and their grants
