# Company security policy

Last verified: 2026-12-16

The **company security policy** is what an Operator writes once, in plain language, about who may do what.
Sentry splits it into **company rules**, which decide the tool calls of every Agent with Sentry on.
The rules are read-only everywhere: only the policy's text changes them.

## How it works

### Writing and splitting

An Operator writes the company security policy on the Operator page, which an install with Sentry shows to an Operator with the `sentry` feature on.
Each save replaces the text and counts up its version, and the policy needs no Agent or gateway restart.
Sentry reads each new version through the Sentry API (`GET /internal/sentry/company-policy`) and splits it into company rules about who may do what.
A company rule is data: the policy's sentence, its kind, what it covers and the realm roles it names.
It covers operations, each a tool of an MCP host and one of its operations or every one, or it covers Agents.
Either list empty covers every one.

A rule is a **grant** or a **restrict**.
A grant opens what it covers to a person who holds one of its roles ("Developers and testers may label issues.").
A restrict refuses it to a person who holds none of them ("Only testers close an issue.").
Sentry decides the kind from the sentence, and every write names it.
A rule stored before rules had a kind restricts, which is what it meant then.

Sentry writes the rules of one version with `PUT /internal/sentry/company-rules`, with the version.
The write replaces every company rule, so a new version's rules replace the old version's.
A write for a version the policy no longer holds is refused as stale, so Sentry splits the newer one.
Until it writes, the earlier version's rules still decide, and the Operator page says so.
The endpoint takes only rules about who may do what.
Rules about which data may go where are Sentry's own and never reach the database ([data-check](data-check.md)).
The Operator page lists the rules under the text, read-only.
The rules are read-only everywhere: no API of the app writes one, and the only way to change them is the policy's text.

### In the tool access dialog

An Agent's tool access dialog shows the company rules that cover it, read-only, beside the Agent's own rules.
Those of the whole Agent show at the top, with a lock.
Each says who it leaves the call to ("Company policy · only testers") or opens it to ("Company policy · developers or testers may").
It quotes the sentence, and says it can't be changed there.

A company rule is mentioned on a row only where it matters.
That is judged on the row's own mode: its rule, its Default or its tool's rule, the draft's included.
A restrict matters where a call could get through, by that mode or by a grant that opens the row.
A grant matters where it opens the row, which that mode does not allow and no person set, also by the tool's rule an operation follows.
A row no rule matters on shows no lock and no company line, and its control keeps its plain name.

A tool or operation that is not blocked shows only a lock beside its control when a company rule covers it.
A rule of the whole Agent counts too.
Its tooltip quotes each distinct sentence of the covering rules once.
Then a line says where the row's own rule comes from, such as "Agent description · “<its words>”".
For a person's rule it reads "Your setting · last changed Dec 7, 3:27 PM", or "<email>'s setting".
Last, in bold, is what is in effect: the two taken together, with what decides the row's own rule.
That is the description, a person's setting, the group's Default, or, for an operation, its tool's rule.
Examples are "In effect: a developer or tester, asked every time by your setting" and "In effect: a tester, allowed by the default for tools that post or change".
The description's words show only in the source line of a tooltip, never on the row.

Where a grant opens the row, the line names it first, with the people it opens the row to.
Those are narrowed to the people every restrict leaves the call to.
Then the line names whom the row's own rule still decides.
An example is "In effect: a developer or tester, allowed by the company security policy; anyone else, blocked by this agent's description".

A row with a rule of its own, from the description or set by a person, shows the same small lock when no company rule matters.
That lock is named "Why this rule", so a screen reader tells it from the company's.
Its tooltip has the same source line and the bold "In effect" line.
An example is "Agent description · “It never relabels issues and never changes what an issue says.”" over "In effect: blocked by this agent's description".
Every row with an explanation shows one lock, never two, and a row that follows its Default shows neither.
The owner's control on such a row is named "Your rule for" the tool or operation, so a screen reader tells it from the company's.

### The owner's rule on a covered row

The owner's rule on a covered tool or operation stays the owner's to change.
The owner can make it stricter than the company rule, in any direction among the stricter modes, and back.
Such a sequence is Allow, then Ask always, then Ask once, then Allow, and every save is taken.
The check is against the company rule, not against the rule before.
No owner rule loosens a company rule, because a restrict is a condition on the person's realm roles, not a mode.
A restrict applies after every other source.
A grant never loosens a rule a person set for the tool or the operation, but it does loosen a group rule.
A company rule changes only with the policy's text.

How the company rules decide a call, with the agent policy's, is under [policy-decisions](policy-decisions.md).

## Guarantees

- Company rules are written by Sentry alone, through the Sentry API, for the policy version an Operator saved, and nobody edits one in the app.
- No owner rule loosens a company rule.

## Related

- [agent-policy](agent-policy.md): the policy an Agent's owner writes, split the same way.
- [policy-decisions](policy-decisions.md): how the company rules decide a call.
- [data-check](data-check.md): the policy's rules about which data may leave.
- [tool-access](tool-access.md): the tool rules the company rules decide beside.
- [sentry](sentry.md): the extension that splits the policy.
- [ask-once](ask-once.md): the remembered answers a company rule can still refuse.
