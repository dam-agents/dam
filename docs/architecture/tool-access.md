# Tool access

Last verified: 2026-12-14

**Tool access** is what one Agent may do with the tools of one MCP Connection, and it belongs to the grant.
Each tool has a **tool rule**, one of four modes.
Allow sends the call, ask always holds every call for the owner, and block refuses it.
Ask once holds the first call and remembers its answer.
The gateway enforces it on the Connection's MCP host, and a policy in an OPA sidecar of the api-server decides each call.

## How it works

### Tool rules

A grant holds one rule for the read tools, one for every other tool, any tool with its own rule, and any operation with its own rule.
A tool the server adds later follows the rule for every other tool.
A group's rule is the default for its tools without their own rule.
The tool access dialog captions its control "Default", "for tools without their own rule, such as tools the server adds later".
It also says how many of the group's tools have their own rule.

Tool rules are stored in a table of their own, one rule per row, not on the grant or the Connection.
A row names an Agent and a Connection, and either a group of tools (the read tools, or every other tool) or one tool.
A row of one tool can also name one operation of that tool.
Its mode is allow, ask always, ask once or block, and its origin says who set it.
A row with no Agent is the Connection's tool mode, and a grant's rows go with the grant.
The Connection still stores the tools it last read from the server.
They, or the Template's own read list, decide which tools are read tools.
Each stored tool keeps the description the server gives it, trimmed and cut to 2,000 characters, or none.
A list read before descriptions were kept has none.
Once after it starts, the api-server reads again, in the background and one at a time, the list of each Connection whose last read succeeded but stored no description.
It reads as Refresh does, so a list read before descriptions were kept gains them.

A grant that sets no access follows the Connection's **tool mode**: read only, needs approval, or allow all.
A Connection with no mode of its own takes its Template's default.
A new grant starts at the stricter of a safe start and that mode.
The safe start allows the read tools and asks for the rest.
Setting the mode clears each grant's own access, so all Agents follow the mode.

Some tools are decided per operation within the tool ([tool-operations](tool-operations.md)).
On an Agent with Sentry on, Sentry writes tool rules from the Agent's description ([tool-rules-from-description](tool-rules-from-description.md)).

### At the gateway

The gateway reads the request body on the Connection's MCP host and finds the tool calls ([security-and-credentials](security-and-credentials.md#the-egress-gate)).
A request that names one Connection gets that grant's rules.
Any other request gets, for each tool, the strictest rule among the Agent's grants on the host.
A grant limited to some Slack channels is checked first, before the policy is asked ([connections](connections.md#channel-limit)).
The policy's data holds a Connection only on its own MCP server's host.
Where the channel limit places a limited grant on another host, the api-server applies the grant's own tool rule.
There it refuses a tool the grant has operation rules for, and an ask once rule asks every time ([ask-once](ask-once.md#in-the-policy)).
The policy decides every call of an Agent with Sentry on and cannot place such a grant.
So for that Agent the grant refuses the reads of its channels instead, whatever its own rule says.
With Sentry on, a request is checked on every host it names, the TLS server name and the Host header, and the strictest outcome stands.
A call that asks on both hosts is refused, since one approval answers one Connection's ask.
A TLS request of such an Agent without a server name is refused with a retry while the Agent holds a grant.
A rule from the description or a group's Default makes none of these refusals looser.
A blocked tool is refused with an error the agent can read.
When a rule of one operation decided the call, the texts about it name that operation, the strictest when the call does several.
Those texts are the error, the approval card in the app and in Slack, and the refusal of a held call.
Such a text reads "the close operation of the tool "issue_write"".
A call decided as the whole tool is named by its tool alone.
A refusal of one tool also names its rule's source.
A rule from the description quotes the description's words, and any other rule of the grant is the Connection's owner's setting.
The texts cite the rule, never how the decision is made.
A call of a tool that asks becomes a **tool-call approval**, shown where network approvals show and also in Slack ([slack-owner-requests](slack-owner-requests.md)).
The owner answers approve once or deny once.
Under ask always nothing is remembered, and the next call asks again.
No answer within the hold window refuses the call.

A custom MCP server with no auth has no Secret, so the gateway does not read its requests, and every tool is allowed.

### Ask once

An ask once rule holds its first call, then follows the answer it remembers, until Ask again ([ask-once](ask-once.md)).

### The policy

An OPA sidecar in the api-server's pod decides each tool call, with one fixed policy the chart ships (`helm/policy/tool_access.rego`).
The rules are data, not code: the api-server pushes the tool rule rows, a Connection's mode rows with the Connection and a grant's rows with the grant.
Each Connection also carries what the database does not hold: its MCP host, its Template's default mode and its read tools.
The policy answers allow, ask or deny, with its reason, the rules that gave the verdict, and the data version it used.
The database stays the source of truth, and still says which grants limit a request; the policy says what each tool call gets.
A read of an Agent's Sentry switch that fails, its own or its launcher's, refuses the request; it never counts as off.
Each check of a request reads that switch once and sends the answer with every question; the policy decides by it, not by its pushed list.
Its table tests run in OPA itself (`mise run //helm:check:policy`).

The api-server keeps the sidecar's copy in step.
It pushes the full data on start and every 30 seconds.
It pushes again after every write that can change a decision: a tool rule, a grant, a Connection's host or tool list, or a removed Connection.
Each change takes a new data version, larger than every earlier one, and the gate refuses a decision from an older version.
A sidecar that restarted empty is filled again as soon as a decision finds no data.

Each row goes with its id, its origin, its reason, who set it, and its remembered answer.
An ask once row with an answer gives that answer's verdict.
A decision names what the gate needs from it:

- the ask once rules without an answer that the call read, the rules of each of its operations included, so the gate can hold the call for them;
- the answer it followed, so a refusal can say it was denied before;
- the operation that decided it, so a refusal can name it.

The gate sends each call's operations in the policy's input, and asks once for each tool and set of operations in a body.

On an Agent with Sentry on, the company security policy and the Agent's own policy decide too ([policy-decisions](policy-decisions.md)).

## Guarantees

- A new grant never starts looser than its Connection's tool mode.
- Only the Connection's owner sets a grant's tool access, or Sentry from the description of an Agent with Sentry on, and every change is written to the security log.
- Every remembered answer, and every reset of one (Ask again or a change of the rule's mode), is written to the security log.
- No rule is decided by an answer given under another mode.
- The gateway reads which grants limit a request on every request, with no cache; an access it cannot read blocks every tool.
- A tool call the policy cannot decide is refused with a retry: the sidecar unreachable, no decision, or a decision from data older than the last change.
- Approve once sends at most one call, only while the Agent still holds the Connection.

## Related

- [connections](connections.md): Connections, grants and their MCP servers.
- [ask-once](ask-once.md): how an ask once rule remembers, follows and forgets its answer.
- [security-and-credentials](security-and-credentials.md): the egress gate that runs the tool-access step.
- [slack-owner-requests](slack-owner-requests.md): how a tool-call approval reaches the owner in Slack.
- [tool-operations](tool-operations.md): a tool decided per operation.
- [tool-rules-from-description](tool-rules-from-description.md): rules from an Agent's description.
- [company-security-policy](company-security-policy.md) and [agent-policy](agent-policy.md): the written policies.
- [policy-decisions](policy-decisions.md): how their rules decide a call.
- [data-check](data-check.md): the check of a call's data.
- [sentry](sentry.md): the extension that writes those rules and answers the data check.
- [call-attribution](call-attribution.md): whom a call acts for.
