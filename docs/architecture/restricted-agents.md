# Restricted Agents

Last verified: 2026-12-17

A **Restricted Agent** is an Agent that carries the restricted mark.
The mark stands for a constraint on where the Agent's data can go.
Today the constraint is on its network, its models and its Connections.

## How it works

### The mark

A create may mark the new Agent as restricted, from the create menu or from a starter kit ([agent-lifecycle](agent-lifecycle.md), [starter-kits](starter-kits.md)).
A starter kit whose network access is full web access cannot make one, and its apply is refused.
The person confirms a summary of what such an Agent does before it exists.
Only the create can set the mark.
No later call sets or clears it, and an Agent that exists cannot become restricted.

A sub-agent or an App of a Restricted Agent is restricted too ([sub-agents](sub-agents.md)).
Its create takes the mark from its parent, whether the parent's Agent or its owner makes it, so every limit that reads the mark holds on it.
The mark is inherited, not chosen: no create makes such a child unrestricted, and no feature of its maker decides it.
A child made before its parent's mark passed on keeps no mark.

Everyone who can open the Agent sees the mark beside its name in its chat, in its settings and in the left nav.

### What it constrains

- Its network: nobody widens it, and a request to a host outside the organization waits for its owner ([restricted-agent-network](restricted-agent-network.md)).
- Its models: it runs only In-house Models, on the harnesses offered to it ([restricted-agent-models](restricted-agent-models.md)).
- Its Connections: it holds only those the operators allow, they open only the hosts named for them, and every write through a tool asks its owner ([restricted-agent-connections](restricted-agent-connections.md)).

### Who is offered one

The internal `restricted-agents` [feature](features.md) decides whether the web UI offers a person a Restricted Agent.
It hides the offer and refuses nothing: a create through the API takes the mark with or without it.
The feature never decides whether an Agent is restricted: an Agent keeps its mark when its owner turns the feature off.

### Usage

A person's choice of a Restricted Agent in the create menu is recorded as the sandbox entry point with a restricted attribute ([usage-tracking](usage-tracking.md)).

## Guarantees

- Only the calls that make an Agent take the mark.
- The mark of an Agent never changes.
- Every sub-agent and App of a Restricted Agent carries the mark.
- In Slack, a Restricted Agent talks only with its owner, in the owner's DM, and posts elsewhere only what its owner approved ([slack-outbound-reach](slack-outbound-reach.md#a-restricted-agent)).
- The web UI offers a Restricted Agent only to a person with the feature on.

## Known limits

- A sub-agent or App made before the mark passed on stays unmarked: its outside requests fail at the handshake, with no reason.

## Related

- [restricted-agent-network](restricted-agent-network.md): what its network reaches.
- [restricted-agent-models](restricted-agent-models.md): which models and harnesses it runs.
- [restricted-agent-connections](restricted-agent-connections.md): which Connections it holds, and its tool calls.
- [access](access.md): roles and permissions, which the constraint builds on.
- [grant-scopes](grant-scopes.md): the scope of a grant.
- [features](features.md): internal features.
