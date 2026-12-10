# Restricted Agents

Last verified: 2026-12-10

A **Restricted Agent** is an Agent that carries the restricted mark.
The mark stands for a constraint on where the Agent's data can go.
Today the mark is a mock: nothing is enforced yet.

## How it works

### The mark

A create may mark the new Agent as restricted, from the create menu or from a starter kit ([agent-lifecycle](agent-lifecycle.md), [starter-kits](starter-kits.md)).
A starter kit whose network access is full web access cannot make one, and its apply is refused.
The person confirms a summary of what such an Agent does before it exists.
Only the create can set the mark.
No later call sets or clears it, and an Agent that exists cannot become restricted.

Everyone who can open the Agent sees the mark beside its name in its chat, in its settings and in the left nav.

### Who is offered one

The internal `restricted-agents` [feature](features.md) decides whether the web UI offers a person a Restricted Agent.
It hides the offer and refuses nothing: a create through the API takes the mark with or without it.
The feature never decides whether an Agent is restricted: an Agent keeps its mark when its owner turns the feature off.

### Usage

A person's choice of a Restricted Agent in the create menu is recorded as the sandbox entry point with a restricted attribute ([usage-tracking](usage-tracking.md)).

## Guarantees

- Only the calls that make an Agent take the mark.
- The mark of an Agent never changes.
- The web UI offers a Restricted Agent only to a person with the feature on.

## Known limits

- Nothing is enforced on a Restricted Agent yet.
- The mark does not pass to the Agents, schedules or Environments a Restricted Agent starts.

## Related

- [access](access.md): roles and permissions, which the constraint will build on.
- [grant-scopes](grant-scopes.md): the scope of a grant.
- [features](features.md): internal features.
