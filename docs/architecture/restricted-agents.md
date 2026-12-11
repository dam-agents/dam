# Restricted Agents

Last verified: 2026-12-11

A **Restricted Agent** is an Agent that carries the restricted mark.
The mark stands for a constraint on where the Agent's data can go.
Today the constraint closes one thing: nobody widens the Agent's network.

## How it works

### The mark

A create may mark the new Agent as restricted, from the create menu or from a starter kit ([agent-lifecycle](agent-lifecycle.md), [starter-kits](starter-kits.md)).
A starter kit whose network access is full web access cannot make one, and its apply is refused.
The person confirms a summary of what such an Agent does before it exists.
Only the create can set the mark.
No later call sets or clears it, and an Agent that exists cannot become restricted.

Everyone who can open the Agent sees the mark beside its name in its chat, in its settings and in the left nav.

### Nobody widens its network

One permission of the [access](access.md) model opens an Agent's network: it covers everything an Agent reaches without asking.
The owner holds it on an ordinary Agent.
On a Restricted Agent no role holds it, the owner included, signed in or by key.
The calls that need it are:

- an allow rule, written or changed;
- a preset other than none;
- an answer to an approval that is remembered, for a path, for a host or for every sub-agent;
- turning web search control off;
- a web search rule that allows.

A call that opens for some inputs only, such as a new rule, needs it for those inputs.
The permission for the network rules themselves stays with the owner.
So the owner adds and removes a deny rule on a Restricted Agent, and answers one approval at a time.
The constraint is read after the roles, so a caller with no right on the Agent is told that, as before.
A Restricted Agent is made with web search control on.

### Who is offered one

The internal `restricted-agents` [feature](features.md) decides whether the web UI offers a person a Restricted Agent.
It hides the offer and refuses nothing: a create through the API takes the mark with or without it.
The feature never decides whether an Agent is restricted: an Agent keeps its mark when its owner turns the feature off.

### Usage

A person's choice of a Restricted Agent in the create menu is recorded as the sandbox entry point with a restricted attribute ([usage-tracking](usage-tracking.md)).

## Guarantees

- Only the calls that make an Agent take the mark.
- The mark of an Agent never changes.
- No API call widens the network of a Restricted Agent, whoever makes it.
- The constraint never allows a call that the roles or the key's scopes deny.
- The web UI offers a Restricted Agent only to a person with the feature on.

## Known limits

- A Restricted Agent still gets the trusted public hosts when it is made, and its requests to other hosts wait as an ordinary Agent's do.
- An answer given in Slack does not pass the access decision, so a remembered answer there is not refused yet.
- The web UI still shows the rule and approval controls that the decision refuses; the web search controls follow it.
- The mark does not pass to the Agents, schedules or Apps a Restricted Agent starts.

## Related

- [access](access.md): roles and permissions, which the constraint will build on.
- [grant-scopes](grant-scopes.md): the scope of a grant.
- [features](features.md): internal features.
