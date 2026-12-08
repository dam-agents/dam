# Company security policy

Last verified: 2026-12-14

The **company security policy** is what an Operator writes once, in plain language, about who may do what.
Sentry splits it into **company rules**, which decide the tool calls of every Agent with Sentry on.
The rules are read-only everywhere: only the policy's text changes them.

## How it works

### The Sentry switch and the Sentry API

An install turns Sentry on with Helm `apiServer.sentry.enabled`, which shows each Agent's Sentry switch in its General settings.
Only the Agent's owner turns the switch, and it is off on a new Agent.
A sub-agent or App has Sentry on while the Agent that launched it has, whether it was made before or after that switch was turned.
With `apiServer.sentry.enabled` false no Agent has Sentry on, whatever its stored switch says.
Sentry reaches the api-server through the Sentry API, `/internal/sentry`, on a port of its own (Helm `apiServer.sentry.port`).
The api-server's Service publishes that port, and no ingress routes to it.
Every request carries the install's service token as a bearer, or is refused with 401.
Sentry reads an Agent's MCP Connections, each with its MCP host and the operations of its tools, with `GET /internal/sentry/agents/{id}/tool-rules`.

### Writing and splitting

An Operator writes the company security policy on the Operator page, which an install with Sentry shows.
Each save replaces the text and counts up its version, and the policy needs no Agent or gateway restart.
Sentry reads each new version through the Sentry API (`GET /internal/sentry/company-policy`) and splits it into company rules.
A company rule is data: the policy's sentence, what it covers and the realm roles any one of which a person must hold.
It covers operations, each a tool of an MCP host and one of its operations or every one, or it covers Agents.
Either list empty covers every one.

Sentry writes the rules of one version with `PUT /internal/sentry/company-rules`, with the version.
The write replaces every company rule, so a new version's rules replace the old version's.
A write for a version the policy no longer holds is refused as stale, so Sentry splits the newer one.
Until it writes, the earlier version's rules still decide, and the Operator page says so.
The endpoint takes only rules about who may do what.
Rules about which data may go where are Sentry's own and never reach the database.
The Operator page lists the rules under the text, read-only.
No API of the app writes a rule, and the only way to change one is the policy's text.

### How the rules decide a call

The company rules decide only Agents with Sentry on.
For them every grant on an MCP host is asked about, an allow-all one included.
Every person the Agent acts for must hold one of the roles of every company rule that covers the call ([call-attribution](call-attribution.md)).
Nobody at all, as for a scheduled run, holds none.
A rule of one operation also covers the unknown operation of its tool, which could be that operation.

A company rule never allows.
An allow, an ask or a remembered allow of the tool rules becomes a deny where a covering rule is not met.
A tool rule's own deny keeps its reason.
The refusal quotes the policy's sentence and names the person, such as `the company security policy says: "Only testers may close issues." and alice does not hold tester`.
For a call nobody is behind, it says so, and it says only an Operator changes the policy.

The rules reach the policy's data with the tool rules, under `company`.
The Agents that have Sentry on are under `sentry_agents`.
A write of the rules, a change of an Agent's Sentry switch, or a new sub-agent or App pushes a new data version.
A grant limited to some channels that the policy cannot place refuses the calls of an Agent with Sentry on ([tool-access](tool-access.md#at-the-gateway)).
A request of such an Agent is checked on every host it names, the TLS server name and the Host header, and the strictest outcome stands.
A call that asks on both hosts is refused, since one approval answers one Connection's ask.
A TLS request of such an Agent without a server name is refused with a retry while the Agent holds a grant.

### In the tool access dialog

An Agent's tool access dialog shows the company rules that cover it, read-only, beside the Agent's own rules.
Those of the whole Agent show at the top, the others under their tool or operation.
Each has a lock, says who it leaves the call to ("Company policy · only testers") and quotes the sentence.
It also says it can't be changed there.

A company rule is mentioned on a row only where it matters, where the row's own mode would let a call through.
That mode is its rule, its Default or its tool's rule, the draft's included.
A blocked row shows no company line, and its control keeps its plain name.
On a covered row that is not blocked, the owner's own control is captioned "Your rule".
Under the company rule an "In effect" line takes the two together, such as "In effect: a developer or tester, and you're asked every time".

### The owner's rule on a covered row

The owner's rule on a covered tool or operation stays the owner's to change.
The owner can make it stricter than the company rule, in any direction among the stricter modes, and back.
Such a sequence is Allow, then Ask always, then Ask once, then Allow, and every save is taken.
The check is against the company rule, not against the rule before.
No owner rule loosens a company rule, because a company rule is a condition on the person's realm roles, not a mode.
The strictest verdict wins across sources.

## The agent policy

Each Agent has a **policy** of its own, which its owner writes in plain language in the Agent's General settings, under its description, on an install with Sentry.
Only the owner changes it; an editor sees the text and its rules read-only.
Each save replaces the text and counts up the Agent's version, from 1 at the first save.
Each save goes to the security log with the Agent, the version and the text's length, never the text.
Deleting the Agent deletes its policy and its rules.

Sentry reads each new version through the Sentry API and splits it into **agent policy rules**, scoped to that Agent, as it splits the company policy.
`GET /internal/sentry/agents/{agentId}/policy` answers `{ agentId, text, version, rulesVersion, rules }`, text "" and version 0 before the owner saves one.
An Agent the install does not hold is 404, and one with Sentry off is 409 `sentry-off`.
`PUT /internal/sentry/agents/{agentId}/policy-rules` takes `{ version, rules: [{ text, kind, operations, roles }] }` and replaces that Agent's rules, and no other Agent's.
It answers 200 `{ version, written }`, 409 `stale-version` when the Agent's policy is at another version, 404 for an Agent the install does not hold, and 400 for anything else it cannot take.
A rule is the policy's clause, verbatim, its kind, `grant` or `restrict`, the operations it covers and the realm roles it names, at least one.
Each operation is an MCP host, a tool, and one of its operations or null for every one; none covers every call of the Agent.
An agent policy names no other Agent, so a rule has no Agents of its own.
A data rule, a rule without a kind or a role, and an operation none of the Agent's MCP Connections reads are refused.
Until Sentry writes a new version's rules, the earlier version's still decide, and the Agent's settings say so.
The rules are stored beside the company rules and are read-only everywhere: only the policy's text changes them.

## Guarantees

- The Sentry API refuses every request without the install's service token, and no ingress routes to its port.
- Company rules are written by Sentry alone, through the Sentry API, for the policy version an Operator saved, and nobody edits one in the app.
- No owner rule loosens a company rule.
- An Agent's policy is changed by its owner alone, every save is written to the security log, and its rules are written by Sentry alone, through the Sentry API, for the version the owner saved.

## Related

- [tool-access](tool-access.md): the tool rules the company rules decide beside.
- [call-attribution](call-attribution.md): the people the Agent acts for, whose roles the rules read.
- [ask-once](ask-once.md): the remembered answers a company rule can still refuse.
