# Agent policy

Last verified: 2026-12-14

An **agent policy** is what an Agent's owner writes, in plain language, about who may do what with that Agent.
Sentry splits it into **agent policy rules**, which decide that Agent's tool calls while it has Sentry on, beside the company security policy's.
The rules are read-only everywhere: only the policy's text changes them.

## How it works

### Writing and splitting

The owner writes the policy in the Agent's General settings, under its description, on an install with Sentry.
The field shows where the Agent's Sentry switch does: to a person with the internal feature `sentry` on, and on an Agent that has Sentry on.
Only the owner changes it; an editor sees the text and its rules read-only.
Each save replaces the text and counts up the Agent's version, from 1 at the first save.
Each save goes to the security log with the Agent, the version and the text's length, never the text.
Deleting the Agent deletes its policy and its rules.

Sentry reads each new version through the Sentry API and splits it into rules scoped to that Agent, as it splits the company policy.
`GET /internal/sentry/agents/{agentId}/policy` answers the text, its version and the rules, text "" and version 0 before the owner saves one.
An Agent the install does not hold is 404, and one with Sentry off is 409 `sentry-off`.
`PUT /internal/sentry/agents/{agentId}/policy-rules` takes the version and its rules, and replaces that Agent's rules and no other Agent's.
It answers 409 `stale-version` when the Agent's policy is at another version, so Sentry splits the newer one.
It answers 404 for an Agent the install does not hold, and 400 for anything else it cannot take.

A rule is the policy's clause, verbatim, its kind, `grant` or `restrict`, the operations it covers and the realm roles it names.
Each operation is an MCP host, a tool, and one of its operations or every one; no operation covers every call of the Agent.
An agent policy names no other Agent.
A data rule, a rule without a kind or a role, and an operation none of the Agent's MCP Connections reads are refused.
Until Sentry writes a new version's rules, the earlier version's still decide, and the Agent's settings say so.

### How the rules decide

The agent policy's rules decide with the company's, in one order ([company-security-policy](company-security-policy.md#how-the-policies-decide-a-call)).
A grant opens what a Default gave, for people who all hold one of its roles; a restrict refuses anyone without its roles.
So a company restrict binds the Agent whatever its own policy grants, and the Agent's own restrict narrows even a company grant.
A refusal by the Agent's own restrict quotes it as `the agent's policy says: "…"` and says only the agent's owner changes it.

### In the tool access dialog

The tool access dialog shows the rules of the Agent's policy that cover it, read-only, above the company's.
Those of every call show at the top, as "Agent policy · only testers · “<its words>” · can't be changed here".
Those of a tool or an operation show under each row they cover and matter on, a grant as "Agent policy · developers may · …".
Each lock is named for its policy: "Set by this agent's policy" or "Set by the company security policy".
Where the Agent's grant opens a row, the "In effect" line names it, such as "In effect: a developer, allowed by this agent's policy; anyone else, blocked".
Every mode of such a row stays the owner's to choose.
No mode is looser than a grant's allow, and a restrict refuses only people the row's own rule never reaches.

## Guarantees

- An Agent's policy is changed by its owner alone, and every save is written to the security log.
- Its rules are written by Sentry alone, through the Sentry API, for the version the owner saved.
- An Agent's own policy never loosens a company restrict.

## Related

- [company-security-policy](company-security-policy.md): the company's rules, the Sentry switch, and the order in which both policies decide.
- [tool-access](tool-access.md): the tool rules the policies decide beside.
