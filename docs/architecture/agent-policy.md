# Agent policy

Last verified: 2026-12-14

Each Agent has a **policy** of its own, which its owner writes in plain language.
Sentry splits it into **agent policy rules**, scoped to that Agent, as it splits the company security policy.
The rules decide the Agent's tool calls beside the company rules, on an install with Sentry.

## How it works

### Writing the policy

The owner writes the policy in the Agent's General settings, under its description, on an install with Sentry.
The field shows where the Agent's Sentry switch does: to a person with the internal feature `sentry` on, and on an Agent that has Sentry on.
Only the owner changes it: saving needs `credentials:manage`, as the Sentry switch does, which no editor or Agent holds ([access](access.md#permissions-and-roles)).
An editor sees the text and its rules read-only.
Each save replaces the text and counts up the Agent's version, from 1 at the first save.
The save goes to the security log with the Agent, the version and the text's length, never the text.
Deleting the Agent deletes its policy and its rules.

### Splitting it into rules

Sentry reads each new version through the Sentry API and splits it into agent policy rules, as it splits the company policy.
`GET /internal/sentry/agents/{agentId}/policy` answers `{ agentId, text, version, rulesVersion, rules }`.
Before the owner saves one, its text is "" and its version 0.
An Agent the install does not hold is 404, and one with Sentry off is 409 `sentry-off`.

`PUT /internal/sentry/agents/{agentId}/policy-rules` takes `{ version, rules: [{ text, kind, operations, roles }] }`.
It replaces that Agent's rules, and no other Agent's, with them, and answers 200 `{ version, written }`.
It answers 409 `stale-version` when the Agent's policy is at another version, so Sentry splits the newer one.
It answers 404 for an Agent the install does not hold, and 400 for anything else it cannot take.

A rule is the policy's clause, verbatim, its kind, `grant` or `restrict`, the operations it covers, and the realm roles it names, at least one.
Each operation is an MCP host, a tool, and one of its operations or null for every one.
A rule with no operations covers every call of the Agent.
An agent policy names no other Agent, so a rule has no Agents of its own.
The endpoint takes only rules about who may do what of the Agent's own MCP Connections.
It refuses a data rule, and a rule without a kind or a role.
It also refuses an operation on a host none of the Agent's MCP Connections serves, or one the tool does not read there.
Until Sentry writes a new version's rules, the earlier version's still decide, and the Agent's settings say so.
The rules are stored beside the company rules, and like them are read-only everywhere.
No API, CLI or screen of the app writes one, and the only way to change them is the policy's text.

### In the tool access dialog

On an Agent with Sentry on, its tool access dialog shows the rules of its policy that cover it, read-only, as it shows the company's.
They show above the company's.
Those of every call show at the top, as "Agent policy · only testers · “<its words>” · can't be changed here".
Those of a tool or an operation show in the lock tooltip of each row they cover and matter on.
There they read "Agent policy · only testers · “<its words>”", or "Agent policy · developers may · “<its words>”" for a grant.
The lock is named "Set by this agent's policy", or "Set by this agent's policy and the company security policy" where rules of both show.
Where an agent policy's grant opens a row, the "In effect" line names it.
An example is "In effect: a developer, allowed by this agent's policy; anyone else, blocked by the default for tools that post or change".

Every mode of a row a policy decides stays the owner's to choose.
A grant's outcome is allow, which no mode is looser than.
A restrict refuses only people the row's own rule never reaches.
So no choice of the owner loosens a policy, and a stricter one stands over a grant.

## Guarantees

- An Agent's policy is changed by its owner alone, and every save is written to the security log.
- Its rules are written by Sentry alone, through the Sentry API, for the version the owner saved.

## Related

- [company-security-policy](company-security-policy.md): the Operator's policy, split the same way.
- [policy-decisions](policy-decisions.md): how the agent policy's rules decide a call.
- [agent-editors](agent-editors.md): who may change an Agent's policy.
- [tool-access](tool-access.md): the tool rules the policy decides beside.
