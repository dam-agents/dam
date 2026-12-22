# Granting to a sub-agent

Last verified: 2026-12-22

An Agent **grants** its own [sub-agents](sub-agents.md) Connections it holds, copies of its network rules and a spend limit, and revokes them, with the `dam` CLI and its own key.
A grant never gives more than the Agent holds at that moment.
A network rule on a sub-agent opens nothing its parent's rules hold back ([egress gate](security-and-credentials.md#the-egress-gate)).

## How it works

### The escalation check

The `parentAgent` role includes `connections:manage`, `egressRules:manage` and `spendLimits:manage` on each sub-agent ([access](access.md)).
The `agent` role includes none of them, so no Agent changes what it holds itself.
The permission alone gives no reach.
The service that writes a grant runs one **escalation check**: a principal grants on a resource only what it holds.
It compares the grant with the holdings of one Agent, the grant's **boundary**:

- an Agent principal's boundary is itself, whichever Agent it names;
- a person's own signed-in session has no boundary, except to grant a sub-agent a Connection: its parent is the boundary then;
- any other request, such as a person's API key or the platform's own work, has the sub-agent's parent as its boundary, or none on an Agent with no parent.

The platform still runs its own work as the owner, with nobody signed in.
So the boundary holds every request but a person's own session, until the platform's own work names its real principal.

`egressRules:manage` opens two calls for an Agent: a copy of network rules, and removing an allow rule.
Every other call under it is a write the check cannot decide, so one check refuses it wherever a boundary holds.
These are a network preset, a rule worded by hand, changing a rule, the platform's own rule and web search.

### A Connection

A grant set within a boundary adds only Connections the boundary Agent holds.
One Connection it does not hold refuses the whole set, and the refusal names that Agent and that Connection.
The set is checked before any credential is made for it, and again under the grant lock, where it is written.

A sub-agent holds a Connection **as its parent holds it**.
Its grant names its parent and stores no scope, tool access, channel limit or derived credential; the table refuses any.
The table also refuses the grant while the parent holds none, and deletes it with the parent's.
One read takes those four from the parent's grant, in the same statement ([grant-scopes](grant-scopes.md#sub-agents)).
So a change of the parent's grant holds for its sub-agents at once.

The platform's own Connection is granted as the sub-agent itself, also when its parent acts as its owner.

### A Slack Connection

Only a person signed in gives a Slack Connection, any that reaches `slack.com` or a host under it, to any Agent.
The platform cannot tell a key in a person's hands from the same key inside an Agent, which any text it reads may steer.
A channel limit holds only if no key gives the Account again ([grant-scopes](grant-scopes.md)).
One check where every grant set is written refuses every other caller, a parent included.

### The hosts a Connection brings

A Connection brings a network rule for each of its hosts ([connections](connections.md#contributions-and-rails)).
On a grant within a boundary, a host is written only where the boundary Agent's own rules let through every request to it at that moment.
A wildcard host is never written this way.
A host left out is recorded as **kept out**, so no later change of the sub-agent's Connections writes it.
The owner adds that rule.

The same record keeps out a host a person removed from any Agent's rules.
A later change of that Agent's Connections does not write it again.
A rule the platform withdraws itself leaves no record, so the host returns with its Connection.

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
The copy is one transaction, under a lock per sub-agent, so two copies at once never mix.
So after a copy, every request the sub-agent's rules let through is one its parent's let through, or one they let through before.
Every request they held back before is still held back.

### A spend limit

A sub-agent's model calls count against every [spend limit](spend-limits.md) of its parent, so a limit on a sub-agent only stops it earlier.
`spendLimits:manage` opens one call on an Agent: it sets and removes a daily limit on the caller's own sub-agent, whoever set it before.
A limit for all agents is a call on the account, where no Agent holds a role.
An Agent with no limit of the same kind sets any amount.
A person's API key is held to the same on a sub-agent.

A limit is refused, and nothing is written, when:

- the Agent named is not the caller's own sub-agent;
- the amount is higher than the parent's own limit of the same kind;
- the sub-agent holds a model provider that its parent does not hold.

### Revoking

An Agent revokes any Connection from its sub-agent, whoever granted it: revoking only narrows what the sub-agent reaches.
Nothing records who granted what.
That includes its last model provider; only its owner then grants it another.
A person's API key revokes any Connection, a grant limited to some Slack channels too.

An Agent removes any allow rule from its sub-agent, whoever wrote it.
It never removes a deny, and never the platform's own rule, since removing a deny widens what the sub-agent reaches.
A person's API key is held to the same on a sub-agent; only the owner, signed in, removes those.

### With the CLI

`dam connection grant <sub-agent> --connection <name>` grants, and `dam connection revoke` revokes.
Each sends only the change, so the Connections the caller does not name stay as they are.
With an Agent's key the list of the owner's Connections is refused.
A name is then read among the Connections the parent holds when granting, and among the sub-agent's when revoking.

`dam network copy <sub-agent> --host <host>` copies the parent's rules for that host.
`dam network revoke <rule-id>` removes one rule.

`dam spend limit set <sub-agent> --usd <amount>` sets a limit, and `dam spend limit clear` removes it.

## Guarantees

- An Agent never adds a Connection to itself, its parent, a sibling or an Agent of the account.
- A sub-agent never holds a Connection its parent does not hold, the platform's own apart, and reaches through it what its parent does, never more.
- An Agent gets a Slack Connection only from a person signed in.
- A sub-agent never acts as its owner on the platform.
- A grant never writes a rule for a host the boundary Agent does not fully reach.
- A refused set writes no grant and makes no credential.
- No network rule or approval lets a sub-agent through to a request its parent's rules hold back, and a copy never lifts a deny the sub-agent holds.
- An Agent never writes, changes or removes a network rule of its own, and never removes a deny from its sub-agent.
- A sub-agent never spends past a spend limit of its parent, whatever limit anyone sets on it.
- An Agent never changes a spend limit that counts its own calls, never continues one, and never changes one on a sub-agent that holds a model provider it lacks.
- A test holds the closed list of calls `connections:manage`, `egressRules:manage` and `spendLimits:manage` open, so a new call fails the build until a person reads it.

## Known limits

- A sub-agent cannot hold less of a Connection than its parent.
- A sub-agent keeps the platform's own Connection when its parent loses it.
- A host comes whole or not at all: a boundary Agent that reaches part of a host grants none of it.
- A copy is all of a host's rules: an Agent cannot grant its sub-agent less of a host than it holds, such as reading where it also writes.
- Once a sub-agent holds a deny for a host, a copied one included, a copy that would add a rule there is refused; the owner grants it.
- A parent raises or removes a limit the owner set on its sub-agent; a hard limit for both goes on the parent.
- The provider check runs when a limit is written: a limit removed earlier stays removed when the owner later grants such a provider.

## Related

- [sub-agents](sub-agents.md): the parent record, and what a new sub-agent holds
- [access](access.md): the roles and the one decision
- [grant-scopes](grant-scopes.md): a grant's scope and its derived credential
- [connections](connections.md): Connections and their grants
- [credential-gateway](credential-gateway.md): the gateway that reads the network rules
