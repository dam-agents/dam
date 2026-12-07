# Tool access

Last verified: 2026-12-06

**Tool access** is what one Agent may do with one MCP Connection's tools; it belongs to the grant.
Each tool has a **tool rule**: allow sends the call, and block refuses it.
Ask always holds every call for the owner; ask once holds the first call and remembers its answer.
The gateway enforces it on the Connection's MCP host; a policy in the api-server's OPA sidecar decides each call.

## How it works

### Tool rules

A grant holds one rule for the read tools, one for every other tool, any tool with its own rule, and any operation with its own rule.
A tool the server adds later follows the rule for every other tool.
A group's rule is the default for its tools without their own rule, and the tool access dialog captions its control "Default", "for tools without their own rule, such as tools the server adds later", with how many of its tools have their own rule.

Tool rules are stored in their own table, one per row, not on the grant or the Connection.
A row names an Agent, a Connection, and a group of tools (the read tools, or every other tool) or one tool.
A row of one tool can also name one operation of that tool.
Its mode is allow, ask always, ask once or block, its origin who set it.
A row with no Agent is the Connection's tool mode; a grant's rows go with the grant.
The Connection stores the tools it last read from the server; they, or the Template's read list, decide which are read tools.
Each stored tool keeps the description the server gives it, trimmed and cut to 2,000 characters, or none; a list read before descriptions were kept has none.

A grant with no access of its own follows the Connection's **tool mode**: read only, needs approval, or allow all.
A Connection with no mode takes its Template's default.
A new grant starts at the stricter of that mode and a safe start, which allows the read tools and asks for the rest.
Setting the mode clears each grant's own access, so all Agents follow it.

### Operations within a tool

Some tools do several things by their arguments: GitHub's `issue_write` closes, reopens, assigns, relabels, edits or creates an issue.
Such a tool is decided per **operation**: an owner can let an Agent relabel issues but not close them.
The api-server reads a call's operations from the shape of its arguments only (`readToolOperations` in `api-server-api`).
It reads which arguments are present and whether one such as `method` or `state` holds an action word, never what an issue says.
A call doing several operations yields all of them; a shape nothing knows is the **unknown operation**.

Which arguments make which operation is data, shipped and per Template ([tool-operations](tool-operations.md)).

Every reader of operations reads the Connection's own.
The gate reads a call by the operations of the Connections that decide it: the named Connection's and each channel-limited grant's on the host.
Otherwise it takes every operation any of the Agent's Connections on the host reads; each is decided and the strictest wins.
A Connection's view carries each tool's operation names, in order, as `toolAccess.operations`; the screen and the CLI show them and check flags against them.
The api-server refuses a rule of an operation the Connection does not read.
A custom MCP Connection has no operations: its owner would choose how its calls are read.

An operation with its own rule takes it; one without follows its tool's rule.
The unknown operation has no rule of its own.
It takes the stricter of its tool's rule and the rule for every other tool, as a tool the server adds later does.
A call doing several operations takes the strictest of their rules, so each must be allowed: block beats ask, ask beats allow.
A rule written for a tool or an operation is stored as its own rule, also one equal to what it would follow (its group's rule, or its tool's).
A rule of an operation nothing reads from a call is refused, and a grant holds at most 500 rules of tools and operations.
The tool access screen expands such a tool into its operations, each with a tool's control; `dam connection scope --agent` sets one with `--operation issue_write.close=block`.

### Rules from the description

An Agent can have **Sentry** on, a switch in its General settings that an install with Sentry shows (Helm `apiServer.sentry`), under the name the install gives it.
With it on, Sentry's onboarding watches the Agent and, whenever its description is set or changes, decides each tool and each operation of its MCP Connections from the description.
It writes the result as tool rules whose origin is the description, one per tool or operation, each with the description's own words as its reason.
The owner sees them in the same tool access dialog and can change any of them.
The dialog shows the Agent's description once, at the top, read-only, under "This agent's description", for reference; no row repeats its words.
Each tool and operation row has a fifth choice beside the four modes, "Default", which names what the row follows now, such as "Default (Ask once)": the group's Default for a tool, the tool's rule for an operation.
A row with no rule of its own has Default selected, such as a tool the server added after the rules were set; choosing it removes the row's own rule, and Save stores none.
A group's control has only the four modes.
A tool or an operation that does not only read and runs without asking, by its own Allow or a Default that follows Allow, shows a warning, "Can change things without asking"; the Default of the tools that post or change set to Allow shows "Tools without their own rule can change things without asking".
The dialog has no summary of the access in its footer, and an Agent's Connections list shows none on the Connection's row: the warnings on the rows say which tools run without asking.
A rule a person set shows "Changed by you", or the email of who changed it, and when it last changed, in the viewer's locale, such as "Changed by you · last changed Dec 7, 3:27 PM"; a group's shows beside its Default, and a rule from the description or copied from the release before shows none.

The onboarding writes through an API of the api-server's own, `/internal/sentry`, served on a port the api-server's Service publishes and no ingress routes to, so it is reachable in the cluster only.
Every request carries the install's service token as a bearer, or is refused.
`GET /internal/sentry/agents/{agentId}/tool-rules` answers `{ agentId, connections }`, one entry per MCP Connection the Agent holds: `{ connection, name, host, tools, operations, rules }`.
`tools` is null until the server's list was read, else one entry per tool, `{ name, readOnly, description? }`, with the description the server gives, so Sentry decides from the server's live tools and what each one does.
The rules are data: a tool, an operation or none, a mode and a reason, checked as a person's save is checked, with the same cap.
A write goes through the same path as a person's save, so it reaches the security log and the policy's data.
A write for an Agent with Sentry off is refused, so no owner gets rules from the description without turning it on.
Turning Sentry off leaves the rules from the description in place; they no longer follow the description.

A rule a person set always wins: a write from the description skips any scope that holds a rule a person set, or one copied from the release before, and never deletes it.
A write rewrites only the rules from the description: one it keeps with the same mode stays, with its remembered answer, even when only its words change; one whose mode changes is written again and loses its answer; one the description no longer names is deleted.
A write from the description also sets both group rules, the read tools and every other tool, from the description, each with a short reason such as "Not named by this agent's description: allowed.".
The read tools are allowed, as every tool mode allows them; every other tool asks once ("… asked once."), or is blocked where the Connection's own tool mode blocks it ("… blocked."), so the description never makes a group looser than the Connection: on a read-only Connection a tool that does not read stays blocked, and on an allow-all or needs-approval Connection it asks once.
So on an Agent with Sentry on, a read tool the description does not name is allowed, and any other, a tool the server adds later included, asks once and then follows its remembered answer, unless the Connection blocks it.
A group rule a person set still equal to the grant's starting access is always written again as the description's, even where its mode is the same, so it carries the description's reason and no "Changed by" mark.
A group rule a person set, or one copied from the release before, wins and is never overwritten, unless it still equals the grant's starting access, the rules stored when the grant was made from the Connection's tool mode: that one the description replaces, also when its owner chose the same value on purpose.
An unchanged group rule keeps its row and its remembered answer when the description is written again, like any other unchanged rule.
A person's save of the tool access keeps the rules from the description it leaves as they were, also one the save drops because it equals its group's or its tool's rule; a rule the save changes becomes that person's.
A person's rule of a tool or an operation keeps the rule the description gives the same scope, its mode and its words, beside it: the save that replaces a rule from the description keeps it, and a write from the description that skips the person's rule notes it there, or forgets it where the description no longer names one.
Such a rule has "Reset to the description", which puts the description's mode back in the draft at once; a save that gives the scope the description's mode again, also by leaving it to follow a rule equal to it, restores the rule from the description, with its words.
No other rule has a Reset: a rule from the description, a copied one, and a person's rule where the description names none go back to the default with the Default choice.

### At the gateway

The gateway reads the request body on the Connection's MCP host to find the tool calls ([security-and-credentials](security-and-credentials.md#the-egress-gate)).
A request naming one Connection gets that grant's rules; any other gets, per tool, the strictest rule among the Agent's grants on the host.
A grant limited to some Slack channels is checked first, before the policy is asked ([connections](connections.md#channel-limit)).
The policy's data holds a Connection only on its own MCP server's host.
Where the channel limit places a limited grant on another host, the api-server applies the grant's own tool rule and refuses a tool it has operation rules for.
The policy decides every call of an Agent with Sentry on and cannot place such a grant.
So for that Agent the grant refuses the reads of its channels instead, whatever its own rule says.
A blocked tool is refused with an error the agent reads.
When a rule of one operation decided the call, the texts name that operation ("the close operation of the tool "issue_write""), the strictest when the call does several.
Those texts are the error, the approval card in the app and in Slack, and the refusal of a held call.
A call decided as the whole tool is named by its tool alone.
A refusal of one tool also names its rule's source: a rule from the description quotes the description's words, and any other rule of the grant is the Connection's owner's setting.
The texts cite the rule, never how it was decided.
A call of a tool that asks becomes a **tool-call approval**, shown with network approvals and in Slack ([slack-owner-requests](slack-owner-requests.md)).
The owner approves once or denies once.
Under ask always nothing is remembered, and the next call asks again.
No answer within the hold window refuses it.

A custom MCP server with no auth has no Secret, so the gateway does not read its requests; every tool is allowed.

### Ask once

An ask once rule holds its first call, then follows the answer it remembers, until Ask again ([ask-once](ask-once.md)).

### The policy

An OPA sidecar in the api-server's pod decides each tool call with one fixed policy the chart ships (`helm/policy/tool_access.rego`).
The rules are data: the api-server pushes the tool rule rows, a Connection's mode rows with the Connection, a grant's rows with the grant.
Each Connection also carries what the database lacks: its MCP host, its Template's default mode and its read tools.
The policy answers allow, ask or deny, with its reason, the rules behind the verdict, and the data version used.
The database stays the source of truth and says which grants limit a request; the policy says what each call gets.
A read of an Agent's Sentry switch that fails, its own or its launcher's, refuses the request; it never counts as off.
Each check of a request reads that switch once and sends the answer with every question; the policy decides by it, not by its pushed list.
Its table tests run in OPA (`mise run //helm:check:policy`).

The api-server keeps the sidecar's copy in step: it pushes the full data on start and every 30 seconds.
It pushes again after any write that can change a decision: a tool rule, a grant, a Connection's host or tool list, a removed Connection.
Each change takes a new data version, larger than any earlier one; the gate refuses a decision from an older one.
A sidecar restarted empty is refilled as soon as a decision finds no data.

Each row goes with its id, its origin, its reason and who set it, and its remembered answer ([ask-once](ask-once.md#in-the-policy)).
A decision names the operation that decided it, so a refusal can name it.
The gate sends each call's operations in the policy's input, and asks once for each tool and set of operations in a body.
The input also names the people the Agent acts for ([call-attribution](call-attribution.md)).

### The company security policy

For an Agent with Sentry on, the rules of the company security policy also decide each call, beside the tool rules ([company-security-policy](company-security-policy.md)).

## Guarantees

- A new grant never starts looser than its Connection's tool mode.
- Only the Connection's owner sets a grant's tool access, or Sentry from the description of an Agent with Sentry on; every change goes to the security log.
- A rule from the description never overrides or deletes a rule a person set, and every write of rules from the description goes to the security log.
- The gateway reads which grants limit a request on every request, uncached; an access it cannot read blocks every tool.
- A call the policy cannot decide is refused with a retry: sidecar unreachable, no decision, or a decision from data older than the last change.
- Approve once sends at most one call, only while the Agent still holds the Connection.

## Related

- [connections](connections.md): Connections, grants, their MCP servers.
- [ask-once](ask-once.md): how an ask once rule remembers, follows and forgets its answer.
- [company-security-policy](company-security-policy.md): the company rules that decide the calls of an Agent with Sentry on.
- [tool-operations](tool-operations.md): how the operations of a tool are defined, shipped and per Template.
- [security-and-credentials](security-and-credentials.md): the egress gate running the tool-access step.
- [slack-owner-requests](slack-owner-requests.md): how a tool-call approval reaches the owner on Slack.
