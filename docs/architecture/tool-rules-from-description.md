# Tool rules from the description

Last verified: 2026-12-16

With **Sentry** on, an Agent's tool rules follow its description.
Sentry decides each tool and each operation of the Agent's MCP Connections from the description, and writes the result as tool rules.
The owner sees them in the tool access dialog and can change any of them, and a rule a person set always wins.

## How it works

### The Sentry switch

An Agent can have **Sentry** on, a switch in its General settings that an install with Sentry shows, under the name the install gives it.
The switch is offered to a person with the internal feature `sentry` on ([features](features.md#levels)), and an Agent with Sentry on always shows it.
Such an install sets Helm `sentry.enabled`, or `apiServer.sentry` for a Sentry installed apart.
Only the Agent's owner turns the switch, and it is off on a new Agent.
A sub-agent or App has Sentry on while the Agent that launched it has, whether it was made before or after that switch was turned.
With `apiServer.sentry.enabled` false no Agent has Sentry on, whatever its stored switch says.
With it on, the api-server lists the Agent to Sentry's onboarding.
Whenever its description is set or changes, the onboarding decides each tool and each operation of its MCP Connections from the description.
It writes the result as tool rules whose origin is the description, one per tool or operation, each with the description's own words as its reason.

### In the tool access dialog

The owner sees them in the same tool access dialog and can change any of them.
The dialog shows the Agent's description once, at the top, read-only, under "This agent's description", for reference.
No row repeats its words.
Each tool and operation row has a fifth choice beside the four modes, "Default", which names what the row follows now, such as "Default (Ask once)".
That is the group's Default for a tool, and the tool's rule for an operation.
A row with no rule of its own has Default selected, such as a tool the server added after the rules were set.
Choosing it removes the row's own rule, and Save stores none.
A group's control has only the four modes.
The dialog has no summary of the access in its footer, and an Agent's Connections list shows none on the Connection's row.
No row warns that it runs without asking: each row's control says what it does.
A rule a person set shows "Changed by you", or the email of who changed it, and when it last changed, in the viewer's locale.
An example is "Changed by you · last changed Dec 7, 3:27 PM".
A group's shows beside its Default, and a rule from the description or copied from the release before shows none.
Nor do a new grant's group rules, until a person chooses them.

### The Sentry API

The onboarding writes through an API of the api-server's own, `/internal/sentry`.
It is served on a port of its own (Helm `apiServer.sentry.port`) that the api-server's Service publishes and no ingress routes to, so it is reachable in the cluster only.
Every request carries the install's service token as a bearer, or is refused with 401.
`GET /internal/sentry/agents?include=sentry-off` answers `{ agents }`, every Agent.
An Agent with Sentry on is `{ id, name, description, sentry: true }`: the name is the id when the Agent has none, and the description is as stored (the onboarder trims it).
An Agent with Sentry off is only `{ id, sentry: false }`, so Sentry sees none of its details.
The onboarder then logs it as turned off rather than deleted.
Without the flag the answer lists only the Agents with Sentry on, which is what an onboarder from before the flag reads.
An api-server from before the flag ignores it and sends no `sentry` key, so the onboarder takes every item as Sentry on.
It reads them from the Agent store in charge, and a store it cannot read fails the request rather than answering an empty list.
`GET /internal/sentry/agents/{agentId}/tool-rules` answers `{ agentId, connections }`, one entry per MCP Connection the Agent holds: `{ connection, name, template, host, tools, operations, rules }`.
`tools` is null until the server's list was read, else one entry per tool, `{ name, readOnly, description? }`, with the description the server gives.
So Sentry decides from the server's live tools and what each one does.
The rules are data: a tool, an operation or none, a mode and a reason, checked as a person's save is checked, with the same cap.
A write goes through the same path as a person's save, so it reaches the security log and the policy's data.
A write for an Agent with Sentry off is refused, so no owner gets rules from the description without turning it on.
Turning Sentry off leaves the rules from the description in place; they no longer follow the description.

### A person's rule wins

A rule a person set always wins.
A write from the description skips any scope that holds a rule a person set, or one copied from the release before, and never deletes it.
A write also skips a rule of a tool or an operation that is looser than the rule above it.
Above an operation is the rule a person set for its tool, else for its group, and above a tool the one for its group.
Where a person set none, the Connection's tool mode is above.
Allow is looser than either Ask, and an Ask than Block.
The answer lists each skipped rule.
The policy reads no rule from the description that decides looser than the rule a person set above it, not even after a remembered allow.
A write rewrites only the rules from the description.
One it keeps with the same mode stays, with its remembered answer, even when only its words change.
One whose mode changes is written again and loses its answer.
One the description no longer names is deleted.

A write from the description also sets both group rules, the read tools and every other tool, from the description.
Each gets a short reason such as "Not named by this agent's description: allowed.".
The read tools are allowed, as every tool mode allows them.
Every other tool asks once ("… asked once."), or is blocked where the Connection's own tool mode blocks it ("… blocked.").
So the description never makes a group looser than the Connection.
On a read-only Connection a tool that does not read stays blocked, and on an allow-all or needs-approval Connection it asks once.
So on an Agent with Sentry on, a read tool the description does not name is allowed.
Any other, a tool the server adds later included, asks once and then follows its remembered answer, unless the Connection blocks it.

A group rule a person chose wins and is never overwritten, also when it equals the grant's starting access.
A save chooses a group rule when it changes its mode or names it as picked by hand.
The starting access is the rules stored when the grant was made from the Connection's tool mode.
A group rule nobody chose that still equals it is written again as the description's, with its reason.
A new grant's group rules are unchosen, and so are rules stored before the platform kept that fact.
An unchanged group rule keeps its row and its remembered answer when the description is written again, like any other unchanged rule.

A person's save of the tool access keeps the rules from the description it leaves as they were.
That includes one the save leaves out because it chose Default for it while the description's rule still decides the same.
A rule the save changes or names as picked by hand becomes that person's, also one equal to the description's.
A person's rule of a tool or an operation keeps beside it the rule the description gives the same scope, its mode and its words.
The save that replaces a rule from the description keeps it.
A write from the description that skips the person's rule notes it there, or forgets it where the description no longer names one.
Such a rule has "Reset to the description", also where its mode equals the description's.
A save that names it as reset restores the description's rule, with its words.
Default removes the person's rule, and the save restores the description's where it equals what the scope then follows.
No other rule has a Reset.
A rule from the description, a copied one, and a person's rule where the description names none go back to the default with the Default choice.

## Guarantees

- A rule from the description never overrides or deletes a rule a person set, except an unchosen group rule equal to the starting access.
- Every write of rules from the description is written to the security log.
- The description never makes a group looser than the Connection's tool mode.
- The Sentry API refuses every request without the install's service token, and no ingress routes to its port.

## Related

- [tool-access](tool-access.md): the tool rules of a grant, and how the gateway and the policy decide a call.
- [tool-operations](tool-operations.md): the operations within a tool that the description also decides.
- [sentry](sentry.md): the extension whose onboarder writes these rules.
