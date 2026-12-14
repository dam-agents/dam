# Tool access

Last verified: 2026-12-06

**Tool access** is what one Agent may do with one MCP Connection's tools; it belongs to the grant.
Each tool has a **tool rule**: allow sends the call, and block refuses it.
Ask always holds every call for the owner; ask once holds the first call and remembers its answer.
The gateway enforces it on the Connection's MCP host; a policy in the api-server's OPA sidecar decides each call.

## How it works

### Tool rules

A grant holds one rule for the read tools, one for every other tool, and any tool's or operation's own rule.
A tool the server adds later follows the every-other-tool rule.

Tool rules are stored in their own table, one per row, not on the grant or the Connection.
A row names an Agent, a Connection, and a group of tools (the read tools, or every other tool) or one tool.
A row of one tool can also name one operation of that tool.
Its mode is allow, ask always, ask once or block, its origin who set it.
A row with no Agent is the Connection's tool mode; a grant's rows go with the grant.
The Connection stores the tools it last read from the server; they, or the Template's read list, decide which are read tools.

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
An operation rule equal to its tool's rule is not stored; a rule of an operation nothing reads from a call is refused.
The tool access screen expands such a tool into its operations, each with a tool's control; `dam connection scope --agent` sets one with `--operation issue_write.close=block`.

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
Its table tests run in OPA (`mise run //helm:check:policy`).

The api-server keeps the sidecar's copy in step: it pushes the full data on start and every 30 seconds.
It pushes again after any write that can change a decision: a tool rule, a grant, a Connection's host or tool list, a removed Connection.
Each change takes a new data version, larger than any earlier one; the gate refuses a decision from an older one.
A sidecar restarted empty is refilled as soon as a decision finds no data.

Each row goes with its id and its remembered answer ([ask-once](ask-once.md#in-the-policy)).
A decision names the operation that decided it, so a refusal can name it.
The gate sends each call's operations in the policy's input, and asks once for each tool and set of operations in a body.
The input also names the people the Agent acts for ([call-attribution](call-attribution.md)).

### The company security policy

An Operator writes the **company security policy** once, in plain language, on the Operator page, which an install with Sentry shows.
Each save replaces the text and counts up its version, and the policy needs no Agent or gateway restart.
Sentry reads each new version through the Sentry API (`GET /internal/sentry/company-policy`) and splits it into **company rules** about who may do what.
A company rule is data: the policy's sentence, the operations it covers (a tool of an MCP host, and one of its operations or every one) or the Agents it covers, either empty for every one, and the realm roles any one of which a person must hold.
Sentry writes the rules of one version with `PUT /internal/sentry/company-rules`, with the version, and the write replaces every company rule, so a new version's rules replace the old version's.
A write for a version the policy no longer holds is refused as stale, so Sentry splits the newer one; until it writes, the earlier version's rules still decide, and the Operator page says so.
The endpoint takes only rules about who may do what: rules about which data may go where are Sentry's own and never reach the database.
The Operator page lists the rules under the text, read-only.
The rules are read-only everywhere: no API of the app writes one, and the only way to change them is the policy's text.
An Agent's tool access dialog shows the company rules that cover it, read-only, beside the Agent's own rules: those of the whole Agent at the top, the others under their tool or operation, each with a lock, who it leaves the call to and the sentence quoted and that it can't be changed there.
A company rule is mentioned on a row only where it matters, where the row's own mode (its rule, its Default or its tool's rule, the draft's included) would let a call through: a blocked row shows no company line, and its control keeps its plain name.
On a tool or an operation a company rule covers and that is not blocked, the owner's own control is captioned "Your rule", and under the company rule an "In effect" line takes the two together, such as "In effect: a developer or tester, and you're asked every time".
The owner's rule on a covered tool or operation stays the owner's to change: the owner can make it stricter than the company rule, in any direction among the stricter modes, and back, such as Allow, then Ask always, then Ask once, then Allow, and every save is taken.
The check is against the company rule, not against the rule before: no owner rule loosens a company rule, because a company rule is a condition on the person's realm roles, not a mode, and the strictest verdict wins across sources.
A company rule changes only with the policy's text.

The company rules decide only Agents with Sentry on, and for them every grant on an MCP host is asked about, an allow-all one included.
Every person the Agent acts for must hold one of the roles of every company rule that covers the call, and nobody at all holds none.
A rule of one operation also covers the unknown operation of its tool, which could be that operation.
A company rule never allows: an allow, an ask or a remembered allow of the tool rules that a covering rule is not met for becomes a deny, and a tool rule's own deny keeps its reason.
The refusal quotes the policy's sentence and names the person, such as `the company security policy says: "Only testers may close issues." and alice does not hold tester`, or says nobody signed in is behind the call, and says only an Operator changes the policy.
The rules go to the policy's data with the tool rules, under `company`, with the Agents that have Sentry on under `sentry_agents`; a write of the rules or a change of an Agent's Sentry switch pushes a new data version.

## Guarantees

- A new grant never starts looser than its Connection's tool mode.
- Only the Connection's owner sets a grant's tool access; every change goes to the security log.
- The gateway reads which grants limit a request on every request, uncached; an access it cannot read blocks every tool.
- A call the policy cannot decide is refused with a retry: sidecar unreachable, no decision, or a decision from data older than the last change.
- Approve once sends at most one call, only while the Agent still holds the Connection.
- The Sentry API refuses every request without the install's service token, and no ingress routes to its port.
- Company rules are written by Sentry alone, through the Sentry API, for the policy version an Operator saved, and nobody edits one in the app.

## Related

- [connections](connections.md): Connections, grants, their MCP servers.
- [ask-once](ask-once.md): how an ask once rule remembers, follows and forgets its answer.
- [tool-operations](tool-operations.md): how the operations of a tool are defined, shipped and per Template.
- [security-and-credentials](security-and-credentials.md): the egress gate running the tool-access step.
- [slack-owner-requests](slack-owner-requests.md): how a tool-call approval reaches the owner on Slack.
