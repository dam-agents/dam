# Giving to a sub-agent

Last verified: 2026-12-10

An Agent **gives** its own [sub-agents](sub-agents.md) Connections it holds, copies of its network rules and a spend limit, and takes them back, with the `dam` CLI and its own key.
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

The role also includes `egressRules:manage`, for two calls only: a copy of network rules, and removing an allow rule.
Every other call under that permission refuses an Agent, and a person's API key on a sub-agent.
These are a network preset, a rule worded by hand, changing a rule, the platform's own rule, web search, and network access for children.
One check makes that refusal for every such call, and it uses the same bound: it lets through only a caller bounded by nothing.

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

### A copy of network rules

An Agent names one host, and the platform copies its own rules for exactly that host to its sub-agent, the denies with the allows ([credential-gateway](credential-gateway.md)).
The Agent words no rule of its own, so every rule a sub-agent gets this way is one a person or a Connection put on the parent.
A person's API key copies the rules of the sub-agent's parent the same way.

The copy is refused, and nothing is written, when:

- the host is a wildcard, or empty;
- the parent has no rule for the host, or one of them is the platform's own;
- the sub-agent holds a deny for the host, for a wildcard that covers it, or for every host;
- a rule of the sub-agent has the same host, port, method and path as a copied one, with the other verdict.

A copied rule the sub-agent already holds with the same verdict is skipped.
A copy with nothing left to write changes nothing, so it is never refused.
The copy is one transaction, under a lock per sub-agent, so two copies at once never mix.
So after a copy, every request the sub-agent's rules let through is one its parent's let through, or one they let through before.
Every request they held back before is still held back.

### A spend limit

A sub-agent's model calls count against every [spend limit](spend-limits.md) of its parent, so a limit on a sub-agent only stops it earlier.
The role includes `spendLimits:manage`, for one call: an Agent sets and removes a daily limit on its own sub-agent, whoever set it before.
An Agent with no limit of the same kind sets any amount.
A person's API key is held to the same on a sub-agent.

A limit is refused, and nothing is written, when:

- the Agent named is not the caller's own sub-agent;
- the amount is higher than the parent's own limit of the same kind;
- the sub-agent holds a model provider that its parent does not hold;
- the limit is one for all agents.

### Taking back

An Agent takes any Connection from its sub-agent, whoever gave it: taking only narrows what the sub-agent reaches.
Nothing records who gave a grant.
The one refusal is a sub-agent's last model provider.
Only a person signed in removes a grant limited to some Slack channels, as on every Agent.
A person's API key takes any Connection, as before.

An Agent removes any allow rule from its sub-agent, whoever wrote it.
It never removes a deny, and never the platform's own rule, since removing a deny widens what the sub-agent reaches.
A person's API key is held to the same on a sub-agent; only the owner, signed in, removes those.

What a sub-agent was given is its own.
A parent that later loses a Connection, a scope or a host does not take it from its sub-agents.

### With the CLI

`dam connection grant <sub-agent> --connection <name>` gives, and `dam connection revoke` takes back.
Each sends only the change, so the Connections the caller does not name stay as they are.
With an Agent's key the list of the owner's Connections is refused.
A name is then read among the Connections the parent holds when giving, and among the sub-agent's when taking back.

`dam network give <sub-agent> --host <host>` copies the parent's rules for that host.
It reads the rules of both Agents first, to ask before a copy that restarts the sub-agent's network gateway.
`dam network revoke <rule-id>` removes one rule.

`dam spend limit set <sub-agent> --usd <amount>` sets a limit, and `dam spend limit clear` removes it.

## Guarantees

- An Agent never adds a Connection to itself, its parent, a sibling or an Agent of the account.
- A sub-agent never gets, through its parent or through an API key, a Connection its parent does not hold at that moment.
- A grant a parent gives never has a wider scope or looser tool access than the parent's own.
- A sub-agent never acts as its owner on the platform.
- A gift never writes a rule for a host its giver does not fully reach.
- A refused set writes no grant and makes no credential.
- A copy of network rules never lets a sub-agent through to a request its parent's rules hold back, and never lifts a deny the sub-agent holds.
- An Agent never writes, changes or removes a network rule of its own, and never removes a deny from its sub-agent.
- A sub-agent never spends past a spend limit of its parent, whatever limit anyone sets on it.
- An Agent never changes a spend limit that counts its own calls, never continues one, and never changes one on a sub-agent that holds a model provider it lacks.
- A test holds the closed list of calls `connections:manage`, `egressRules:manage` and `spendLimits:manage` open, so a new call fails the build until a person reads it.

## Known limits

- A parent takes from its sub-agent what the owner gave it there, and the owner must give it again.
- A host comes whole or not at all: a giver that reaches part of a host gives none of it.
- A gift is checked once, when it is written, so a sub-agent keeps what its parent later loses.
- A copy is all of a host's rules: an Agent cannot give its sub-agent less of a host than it holds, such as reading where it also writes.
- Once a sub-agent holds a deny for a host, a copied one included, a copy that would add a rule there is refused; the owner gives it.
- A parent raises or removes a limit the owner set on its sub-agent; a hard bound goes on the parent.
- The provider check runs when a limit is written: a limit removed earlier stays removed when the owner later gives such a provider.

## Related

- [sub-agents](sub-agents.md): the parent record, and what a new sub-agent holds
- [access](access.md): the roles and the one decision
- [grant-scopes](grant-scopes.md): a grant's scope and its derived credential
- [connections](connections.md): Connections and their grants
- [credential-gateway](credential-gateway.md): the gateway that reads the network rules
