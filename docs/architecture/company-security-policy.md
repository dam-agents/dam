# Company security policy

Last verified: 2026-12-14

The **company security policy** is what an Operator writes once, in plain language, about who may do what.
Sentry splits it into **company rules**, which decide the tool calls of every Agent with Sentry on.
Each Agent's owner may also write an **agent policy**, split the same way into rules for that Agent alone.
The rules are read-only everywhere: only the policy's text changes them.

## How it works

### The Sentry switch and the Sentry API

An install turns Sentry on with Helm `apiServer.sentry.enabled`, and the [`sentry` feature](features.md#levels) offers each Agent's switch in its General settings.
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
A company rule is data: the policy's sentence, its kind, what it covers and the realm roles it names.
It covers operations, each a tool of an MCP host and one of its operations or every one, or it covers Agents.
Either list empty covers every one.
A rule is a **grant** or a **restrict**.
A grant opens what it covers to a person who holds one of its roles ("Developers and testers may label issues.").
A restrict refuses it to a person who holds none of them ("Only testers close an issue.").
Every write names the kind.
A rule stored before rules had a kind restricts, which is what it meant then.

Sentry writes the rules of one version with `PUT /internal/sentry/company-rules`, with the version.
The write replaces every company rule, so a new version's rules replace the old version's.
A write for a version the policy no longer holds is refused as stale, so Sentry splits the newer one.
Until it writes, the earlier version's rules still decide, and the Operator page says so.
The endpoint takes only rules about who may do what.
Data rules are Sentry's own and never reach the database.
The Operator page lists the rules under the text, read-only.
No API of the app writes a rule, and the only way to change one is the policy's text.

### How the policies decide a call

The company rules and the agent policy rules decide only Agents with Sentry on.
For them every grant on an MCP host is asked about, an allow-all one included.
The policy decides each operation of a call in this order, and the strictest outcome over the call's operations decides the call, as for the tool rules alone:

1. The base: the tool rules ([tool-access](tool-access.md)), with Ask always, Ask once and remembered answers.
   That is the operation's own rule, else its tool's, else its group's Default, or the Connection's tool mode.
2. Every grant of either policy that covers the operation opens it, as allowed, when every person behind the call holds one of its roles ([call-attribution](call-attribution.md)).
3. The owner's own rule of the operation, or of the tool it follows, still stands where it is stricter.
   A grant opens only what a group's Default or a tool mode gave.
4. Every restrict, of either policy, that covers the call refuses it when any person the Agent acts for holds none of its roles.

So a restrict always beats a grant.
A company restrict binds every Agent, and an agent policy's grant never loosens it; an agent policy's restrict narrows even the company's grants for its Agent.
Nobody behind the call, as for a scheduled run, gets no grant and is refused by every restrict that covers it.
A grant covers the operation it names, every operation of a tool it names whole, or every call of the Agent where it names none.
A grant of one operation never opens the unknown operation, which could be another one.
A restrict of one operation also covers the unknown operation of its tool, which could be that operation.
A grant with no access of its own, which follows the Connection's tool mode, is opened only when every operation of the call is.
An operation a grant opens is allowed outright, so it is not asked about and no remembered answer applies to it; an ask the result keeps asks as before.

A tool rule's own deny keeps its reason.
An allow, an ask or a remembered allow that a restrict refuses becomes a deny, the company's restrict named before the Agent's own.
A refusal by a company restrict quotes the policy's sentence and names the person, such as `the company security policy says: "Only testers may close issues." and alice does not hold tester`.
For a call nobody is behind, it says so, and it says only an Operator changes the policy.
A refusal by an agent policy's restrict quotes it the same way ([agent-policy](agent-policy.md)).
The decision names the grant that opened a call.

The rules of both policies reach the policy's data with the tool rules and the Agents that have Sentry on.
A write of either policy's rules, a change of an Agent's Sentry switch, or a new sub-agent or App pushes a new data version.
A grant limited to some channels that the policy cannot place refuses the calls of an Agent with Sentry on ([tool-access](tool-access.md#at-the-gateway)).
A request of such an Agent is checked on every host it names, the TLS server name and the Host header, and the strictest outcome stands.
A call that asks on both hosts is refused, since one approval answers one Connection's ask.
A TLS request of such an Agent without a server name is refused with a retry while the Agent holds a grant.

### In the tool access dialog

An Agent's tool access dialog shows the company rules that cover it, read-only, beside the Agent's own rules.
Those of the whole Agent show at the top, with a lock.
Each says who a restrict leaves the call to ("Company policy · only testers"), or whom a grant opens it to ("Company policy · developers or testers may").
It quotes the sentence, and says it can't be changed there.
A tool or an operation a company rule covers, one of the whole Agent included, shows only a lock beside its control; its tooltip quotes each distinct sentence of the covering rules once, then where the row's own rule comes from ("Agent description · “<its words>”", "Your setting · last changed <date and time>"), and says in bold what is in effect, the two taken together, with what decides the row's own rule: the description, a person's setting, the group's Default, or, for an operation, its tool's rule.
The description's words show only on that source line, never on the row.
A row with a rule of its own, from the description or set by a person, and no company rule that matters shows a small info button, "Why this rule", whose tooltip is the same source line and "In effect" line; a row shows the lock or the info button, never both, and a row that follows its Default shows neither.

A company rule is mentioned on a row only where it matters, judged on the row's own mode: its rule, its Default or its tool's rule, the draft's included.
A restrict matters where a call could get through, by that mode or by a grant that opens the row.
A grant matters where it opens the row: that mode does not allow, and it is not the row's own rule nor its tool's (the row follows a Default).
A row no rule matters on shows no lock, and its control keeps its plain name.
On a row one matters on, the owner's control is named "Your rule for" the tool or operation, so a screen reader tells it from the company's.
The tooltip's "In effect" line takes the two together, such as "In effect: a developer or tester, asked every time by your setting" or "In effect: blocked by this agent's description".
Where a grant opens the row, the line names the people it opens the row to first, then what anyone else gets.
Those people are narrowed to the ones every restrict leaves the call to.
For example, "In effect: a developer or tester, allowed by the company security policy; anyone else, blocked by the default for tools that post or change".

### The owner's rule on a covered row

The owner's rule on a covered tool or operation stays the owner's to change, in any direction and back.
The check is against the company rule, not against the rule before.
No owner rule loosens a company rule: a restrict is a condition on the person's realm roles, not a mode, and applies after every other source.
A grant never loosens the owner's own rule of a tool or an operation.

## Guarantees

- The Sentry API refuses every request without the install's service token, and no ingress routes to its port.
- Company rules are written by Sentry alone, through the Sentry API, for the policy version an Operator saved, and nobody edits one in the app.
- No owner rule loosens a company rule, and no grant loosens the owner's own rule of a tool or an operation.
- A restrict of either policy refuses every call it covers for a person without one of its roles, on a Connection the gateway reads ([call-attribution](call-attribution.md#where-the-token-goes)).

## Related

- [agent-policy](agent-policy.md): the policy each Agent's owner writes, whose rules decide beside the company's.
- [tool-access](tool-access.md): the tool rules the company rules decide beside.
- [call-attribution](call-attribution.md): the people the Agent acts for, whose roles the rules read.
- [ask-once](ask-once.md): the remembered answers a company rule can still refuse.
