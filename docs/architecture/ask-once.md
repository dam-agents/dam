# Ask once

Last verified: 2026-12-15

An **ask once** tool rule asks the owner on its first call and remembers the answer.
Later calls follow the remembered answer without asking, until someone resets it.
The tool rules and the gate that enforces them are in [tool-access](tool-access.md).

## How it works

### The remembered answer

An ask once rule asks on its first call, and its answer becomes the rule's **remembered answer**: the verdict, who gave it and when.
Later calls follow it without asking.
A remembered allow sends the call on to the egress rules.
A remembered deny refuses it with a text that says it was denied before.
An answer covers exactly what its rule covers: the read tools, every other tool, one tool or one operation of a tool.
It holds until it is reset; it never expires.

### Where answers live

Answers are stored in a table of their own, one per rule, and go with their rule.
A rule that is deleted, written again or set to another mode drops its answer.
Saving a tool access writes again only the rules it changes, so the answers of the others stay.
**Ask again**, on the remembered answer in the tool access dialog, forgets it, and the next call asks.

### Asking and answering

The approval of a call held for an ask once rule names the rules its answer is remembered for.
Its card says the answer will be remembered, in the app and in Slack.
The answer releases the held call at once, and every identical call that joined the same approval.
Approve once lets them all through, since the remembered allow would.
The approvals service then writes the answer, which reaches the policy like any other change.
Denying several waiting requests at once is not such an answer.
It refuses each held call once and stores nothing, as its confirmation says, so the rule asks again on the next call.
For now anyone who can use the Agent may answer and reset: the owner and its editors, the person asking included.

### In the policy

Each row goes with its id and its remembered answer, and an ask once row with an answer gives that answer's verdict.
A decision names the ask once rules without an answer that the call read, the rules of each of its operations included.
The gate holds the call for them, and the approval's answer is remembered for each.
A decision also names the answer it followed, so a refusal can say it was denied before.
On a channel-limited grant the policy cannot see on a host, an ask once rule asks every time ([tool-access](tool-access.md#at-the-gateway)).
No answer is stored or followed for it, and its card does not say the answer will be remembered.

## Guarantees

- Every remembered answer, and every reset of one (Ask again or a change of the rule's mode), is written to the security log.
- No rule is decided by an answer given under another mode.

## Related

- [tool-access](tool-access.md): the tool rules, the gate and the policy that decide a call.
- [slack-owner-requests](slack-owner-requests.md): how a tool-call approval reaches the owner on Slack.
