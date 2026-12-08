# Tool access on OPA

**Status: proposed (2026-12-06), on branch `dam_integration`.**
The design behind it is agreed with the user; DAM's team has agreed to the direction.

## Problem Statement

An owner who grants an Agent an MCP Connection can set, per tool, whether the Agent may call it: allow, ask or block.
That control is manual and coarse.
The owner has to read every tool of every server and decide each one, for every Agent, although the Agent's own description already says what it is for.
A tool that does several things through its arguments gets one rule: GitHub's `issue_write` closes, reopens, assigns, relabels and edits an issue, so an owner cannot let an Agent relabel issues without also letting it close them.
The decision ignores who asked: an Agent an editor uses does whatever the owner allowed, whatever the editor's role in the company.
There is no company-wide rule at all, so a company that wants only testers to close issues has to set it on every Agent by hand.
And an approval is never remembered: an owner who answers the same question every day for an Agent that does the same thing every day has no way to say "yes, from now on".

## Solution

Tool access keeps its look and feel, and its decision moves to OPA, filled in for the owner.

- **Rules from the description:** when an Agent's description is set or changes, Sentry's onboarding decides each tool, and each operation within a tool, from the description, and writes the result as tool rules to DAM's database.
  The owner sees them in the same tool access screen, marked "from the description", and can change any of them.
- **Operations:** a tool that does several things through its arguments shows them as operations, each with its own tool rule.
- **Four modes:** Allow, Ask always, Ask once and Block.
  Ask always asks on every call, as asking does today.
  Ask once asks the first time, remembers the answer, and never asks again until someone chooses "Ask again".
- **The company security policy:** an Operator writes it once, in plain language, on the Operator page.
  Sentry splits it into rules about who may do what, decided by the realm roles of the person the Agent acts for, and shows them under the text.
- **One decision:** the gate asks one OPA policy, in a sidecar of the api-server, for every MCP tool call.
  The policy decides from the Agent's tool rules, any remembered answers, and the company's rules, for the people the Agent acts for.
  The strictest verdict wins: block beats ask, and ask beats allow.

## User Stories

1. As an owner, I want my Agent's tool rules to be filled in from its description, so that I do not have to decide every tool of every server myself.
2. As an owner, I want to see which tool rules came from the description and which I set, so that I know what I decided and what was decided for me.
3. As an owner, I want to change any tool rule in the same tool access screen as today, so that I keep control without learning a new screen.
4. As an owner, I want a tool such as `issue_write` to show its operations (close, reopen, assign, label, edit, create), so that I can allow relabelling and block closing.
5. As an owner, I want each operation to have its own mode, so that one tool can be partly allowed.
6. As an owner, I want an operation without a rule of its own to follow its tool's rule, so that I set a tool once and only the exceptions per operation.
7. As an owner, I want a tool the server adds later to follow the rule for every other tool, so that a new tool is never silently allowed.
8. As an owner, I want to choose Ask always for a tool, so that I see every call of a tool I never want to run unattended.
9. As an owner, I want to choose Ask once for a tool, so that I answer once and the Agent carries on without asking me again.
10. As an owner, I want my answer to an Ask once tool to be remembered for exactly what the rule covers, so that it neither spreads to other tools nor stays too narrow to help.
11. As an owner, I want a remembered answer to hold until I change it, so that it does not lapse without my knowing.
12. As an owner, I want to see a remembered answer, who gave it and when, so that I can trust what is in force.
13. As an owner, I want an "Ask again" action on a remembered answer, so that I can take a decision back.
14. As an owner, I want a remembered deny to refuse the call with a reason that says it was denied before, so that the Agent and I understand why.
15. As an owner, I want changing a tool rule's mode to clear its remembered answer, so that a new rule is never decided by an old answer.
16. As an owner, I want my own tool rules to survive a change of the Agent's description, so that re-onboarding never undoes what I set.
17. As an owner, I want the rules that came from the description to follow a new description, so that the Agent's tools keep up with its job.
18. As an owner, I want each refusal to name the rule behind it (the Agent's description, my setting, or the company policy), so that I know where to change it.
19. As an owner, I want an approval for an Ask once tool to say the answer will be remembered, so that I know what my click does.
20. As an owner, I want my existing tool access settings to carry over unchanged, so that no Agent gains or loses a tool on upgrade.
21. As an editor, I want to see an Agent's tool rules and to answer its asks, so that I can work with the Agent the owner shared with me.
22. As an Operator, I want to write the company security policy once, in plain language, so that every Agent follows it.
23. As an Operator, I want to see the rules Sentry split from the policy, with the roles each needs, so that I can check the policy was understood.
24. As an Operator, I want a rule about who may do what to apply to every Agent the rule names, so that I do not set it Agent by Agent.
25. As an Operator, I want the company's rules to be decided by the realm roles in Keycloak, so that one place says what someone is.
26. As an Operator, I want a change of who holds a role to take effect without a change to the policy, so that moving someone between teams is immediate.
27. As a developer prompting an Agent, I want a call the company policy reserves for testers to be refused with the policy's own sentence, so that I know it is the process and not a fault.
28. As a tester prompting the same Agent, I want that call to go through, so that the policy follows my role and not the Agent's owner.
29. As a person sharing an Agent with a colleague who is using it at the same time, I want each call decided for the people of the Session that made it, so that no one gains or loses permissions from another person's turn in another Session.
30. As a security reviewer, I want a call with no person behind it (a scheduled run, a channel turn without a signed-in sender) to be refused by any company rule that covers it, so that it fails closed.
31. As a security reviewer, I want every call decided from the latest saved rules, so that a change never lags behind a stale copy.
32. As a security reviewer, I want the gate to refuse a call when OPA cannot be reached or its data is older than the last change, so that it fails closed.
33. As a security reviewer, I want one reviewed policy to evaluate rules that are data, so that no generated code decides a call.
34. As a security reviewer, I want every rule change, remembered answer and reset in the security log, so that I can tell who decided what.
35. As a security reviewer, I want concurrent identical calls waiting on one ask to be released by its one answer, so that an Agent cannot slip a second call past a pending ask.
36. As a security reviewer, I want an approved call to still pass the Agent's egress rules, so that asking never reaches further than allowing.
37. As a developer of DAM, I want the gate's tool-access step to stay one step in the gate, so that the rest of the gate does not change.
38. As a developer of DAM, I want the operations of a call to be read from its arguments in one place, so that adding a tool's operations is one change.
39. As a developer of Sentry, I want onboarding to write tool rules through one api-server endpoint, so that Sentry never needs DAM's database.
40. As a developer of Sentry, I want the company policy's split to write its rules the same way, so that both kinds of rule reach OPA by one path.
41. As an owner, I want to see on my Agent's tool access screen the company rules that cover it, with the policy's own sentence, so that I know a tool I allowed is still limited by the company policy.
42. As an owner, I want the company rules on that screen to be read-only, so that it is clear they change only through the company security policy.
43. As an Operator, I want the company's rules to change only when I change the policy's text, so that the text is the one place that says them.

## Implementation Decisions

- **OPA runs as a sidecar container in the api-server's pod.**
  The gate reaches it on the pod's own network, and it shares the api-server's life cycle.

- **The database is the source of truth; OPA holds a copy.**
  Tool rules, remembered answers and company rules are stored in DAM's database and pushed to the sidecar's data.

- **The rules are data, evaluated by one fixed Rego module.**
  Onboarding writes rows, not Rego.
  The module is reviewed like code and ships with the chart.

- **Tool rules** have a scope (Agent, Connection, tool, and operation or none for the whole tool), a mode (allow, ask always, ask once, block), an origin (description, user, migrated) and a reason.

- **Remembered answers** belong to an Ask once tool rule, cover exactly what the rule covers, hold until reset, and record the verdict (allow, deny), who gave it and when.

- **Company rules** belong to a version of the company security policy: the sentence they come from, the operations or Agents they cover, and the realm roles any one of which a person must hold.
  They are stored in DAM's database but cannot be edited: they change only when the policy's text changes, and a new version replaces its rules.
  Their one writer is Sentry's split, through the internal endpoint; no API, CLI or screen creates, edits or deletes a single company rule, and no tool rule overrides one.

- **The company policy's data rules** (which data may leave) are not stored in DAM and do not appear in its screens; they stay with Sentry's data check.

- **Migration:** today's grant tool access and the Connection's tool mode map one to one onto tool rules with origin "migrated"; ask maps to Ask always.

- **Re-onboarding** rewrites only tool rules whose origin is the description.

- **Changing a tool rule's mode, or "Ask again",** deletes its remembered answer.

- **Who may change rules and answer asks:** the Agent's owner changes its tool rules and chooses "Ask again", as owners change a Connection's tool access today.
  Anyone who can use the Agent, owner and editors, answers its asks, the person asking included.
  TODO: decide with DAM's team who else may change tool rules (#10), before the feature leaves experimental.

- **The decision**, for each operation of the call:
  the Agent's tool rule (an operation without a rule follows its tool's rule, then the grant's rule for every other tool) gives allow, ask or block, and an Ask once rule with a remembered answer gives that answer;
  every company rule that covers the operation or the Agent must be met by every person the Agent acts for, and no person at all fails it.
  The call's verdict is the strictest over all operations and sources, with the deciding rule's reason.

- **The decision's shape**, which the gate and the policy share (from the agreed design):

  ```
  input:    { agent, connection, host, tool, operations[], people: [{ username, roles[] }] | null }
  decision: { verdict: "allow" | "ask" | "deny", reason, rules[], version }
  ```

- **Keeping the copy in step:** the api-server pushes every change to the sidecar with a new data version, and the full data on start and every 30 seconds.
  The gate refuses a decision made from a version older than the last one it wrote.

- **The gate's tool-access step** reads the tool call and its operations from the body (the gateway already sends the body for checked Connections), reads the people the Agent acts for from the ACP relay's record in the same process, asks OPA, and acts on the verdict.
  A deny refuses with the reason.
  An ask goes to the existing tool-call hold, with its approvals in DAM and Slack, its joining of identical calls and its time-out; the answer releases the held call at once and, for an Ask once rule, is written as the remembered answer.
  An allow goes on to the egress rules, as today.

- **The people the Agent acts for** come from the ACP relay's record of open turns, for the Session that made the call: the Senders of the turns running in that Session, joined by anyone who steered them.
  Every MCP entry the runtime writes carries the Session's reference in a header, which the gate reads and the gateway strips before the call leaves.
  A call without a Session reference acts for nobody, so a company rule that covers it refuses it.
  Sessions of one Agent share its machine, so this attributes calls correctly for an Agent that behaves; it is not a boundary between Sessions.

- **The UI** keeps the tool access screen and the approval card.
  A tool with operations expands into them; each rule shows its mode, its origin and, for Ask once, its remembered answer with "Ask again".
  The Operator page shows the company security policy and, read-only, the rules split from it.
  The tool access screen keeps its text short.
  At the top it shows the Agent's description, read-only, for reference, and the company rules that cover the whole Agent, each with a lock, the roles it needs ("Company policy · only testers"), the policy's sentence and "can't be changed here".
  A group's control is its tools' default, captioned "Default", "for tools without their own rule, such as tools the server adds later", and the group counts how many of its tools have their own rule ("26 of 28 have their own rule").
  No row repeats the description's words, and no row carries an "exception" badge.
  Each tool and operation row has a fifth choice, "Default (<what it follows now>)", selected while the row has no rule of its own; choosing it removes the row's rule; the group's control keeps its four modes.
  A tool or an operation that changes things and runs without asking shows a warning, "Can change things without asking", and so does the Default of the tools that post or change set to Allow; there is no access summary in the dialog's footer or on the Agent's Connections row.
  A rule a person set shows "Changed by you" (or their email) and when it last changed, a group's beside its Default; a rule from the description shows none.
  Only a rule a person set, on a scope the description has a rule for, has "Reset to the description", which restores the description's rule; the description's rule of the scope is kept on the person's rule for it.
  A row with a rule of its own and no company rule that matters shows an info button, "Why this rule", whose tooltip says what decides it ("In effect: blocked by this agent's description: “<its words>”"); a row that follows its Default shows none.
  A tool or an operation a company rule covers, and that is not blocked anyway, shows only a lock beside its control, with no mode control of its own; its tooltip gives each distinct sentence once and what is in effect, with what decides the row's own rule ("In effect: a tester, allowed by your setting", "In effect: blocked by this agent's description: “<its words>”"); the description's words show only there.
  The owner's own rule stays beside it, named "Your rule for" the tool or operation, and stays editable.

- **An owner can make a covered rule stricter, never looser, and back again.**
  On a tool or an operation a company rule covers, the owner may set any mode, in any order (Allow, Ask always, Ask once, Allow), and each save is taken, because each is at least as strict as the company rule.
  The check is against the company rule, not against the rule before, and it needs no lock or refusal: a company rule is a condition on the person's realm roles, not a mode, and the strictest verdict wins across sources, so no owner rule loosens a company rule.
  The company rule changes only with the policy's text.

- **Sentry's onboarding and the company policy's split** write through an internal api-server endpoint, authenticated with the install's service token, reachable in the cluster only.

- **The per-Agent Sentry switch** stays: it turns on rules from the description, company rules and the data check for an Agent.

- **Data governance** is outside this change's decision: after OPA allows a call on an Agent with Sentry on, the gate asks Sentry's data check, as on the earlier branch.

## Testing Decisions

- **A good test** drives a unit through its external interface and checks what a caller sees: the verdict and reason for a request, the rows a write leaves, the screen a user gets.
  It never reaches into a unit's internals.
- **The policy** gets table tests run by OPA itself: every mode, both kinds of ask with and without a remembered answer, an operation without a rule, a new tool, company rules for one person, two people and nobody, and strictest-wins across sources.
- **The gate** is tested through its request interface, with the sidecar faked at its HTTP boundary: each verdict, the hold for an ask, the remembered answer written for Ask once, a stale data version and an unreachable sidecar refused, and egress rules still applied after an approval.
  Prior art: the existing gate tests and the tool-access gate tests.
- **The sync** is tested between the api-server and a real OPA: a change reaches the sidecar with a new version, a restarted sidecar is filled again, and a decision on old data is refused.
- **The migration** is tested on every combination of today's grant access and Connection tool mode, and checks that no Agent gains or loses a tool.
  Prior art: the existing grant tool access and Connection tool access tests.
- **The UI** is tested on the tool access rows and dialog: operations under a tool, the four modes, origins, a remembered answer and "Ask again", and the company rules covering the Agent, read-only, under their operation or at the top.
  Prior art: the existing grant tool access UI tests.
- **The onboarding endpoint** is tested through HTTP: it refuses without the token, writes description rules, and leaves user rules alone.
- **End to end,** a clean install runs the Sentry on DAM demo's three acts live, plus an Ask once moment: the first call asks, the answer is given, and the next call goes through without asking.

## Out of Scope

- Letting anyone but the owner change tool rules; it is decided with DAM's team (#10) before the feature leaves experimental.
- Expiry of remembered answers.
- Remembered answers narrower than their rule, such as per repository or per person.
- Moving data governance into OPA; it stays Sentry's own check after OPA.
- MCP servers without auth, which the gateway does not read today.
- Several api-server replicas sharing the record of whom an Agent acts for.

## Further Notes

- This replaces the decision of the tool access built in `mcp-tool-approval`, not its screens, its approvals or its egress rules.
- The separate MCP policy enforcement point of the earlier `sentry-dam` branch is not carried over: the gate is the one place a call is decided.
- The full design, with its decisions, is in the user's handoff notes of 2026-12-06.
- [Agent policy, and policies that grant](agent-policy.md) extends this plan: a policy per Agent, policy rules that grant as well as restrict, and their precedence over the description.
