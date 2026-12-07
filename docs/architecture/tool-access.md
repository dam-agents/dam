# Tool access

Last verified: 2026-12-06

**Tool access** is what one Agent may do with the tools of one MCP Connection, and it belongs to the grant.
Each tool has a **tool rule**: allow sends the call, ask holds it for the owner, and block refuses it.
The gateway enforces it on the Connection's MCP host, and a policy in an OPA sidecar of the api-server decides each call.

## How it works

### Tool rules

A grant holds one rule for the read tools, one for every other tool, any tool with its own rule, and any operation with its own rule.
A tool the server adds later follows the rule for every other tool.

Tool rules are stored in a table of their own, one rule per row, not on the grant or the Connection.
A row names an Agent and a Connection, and either a group of tools (the read tools, or every other tool) or one tool.
A row of one tool can also name one operation of that tool.
Its mode is allow, ask always or block, and its origin says who set it; ask once is reserved for later.
A row with no Agent is the Connection's tool mode, and a grant's rows go with the grant.
The Connection still stores the tools it last read from the server: they, or the Template's own read list, decide which tools are read tools.

A grant that sets no access follows the Connection's **tool mode**: read only, needs approval, or allow all.
A Connection with no mode of its own takes its Template's default.
A new grant starts at the stricter of a safe start and that mode.
The safe start allows the read tools and asks for the rest.
Setting the mode clears each grant's own access, so all Agents follow the mode.

### Operations within a tool

Some tools do several things through their arguments: GitHub's `issue_write` closes, reopens, assigns, relabels, edits or creates an issue.
Such a tool is decided per **operation**, so an owner can let an Agent relabel issues and block closing them.
The api-server reads a call's operations from the shape of its arguments only (`readToolOperations` in `api-server-api`): which arguments are present, and whether an argument such as `method` or `state` holds one of a few words that choose what the tool does, never what an issue says.
A call that does several operations yields all of them, and a shape nothing knows is the **unknown operation**.

A tool's operations are data, not code: `tool-operations.json` in `api-server-api`, keyed by tool name, checked against the `ToolOperationsDefinition` schema when the api-server, the UI or the CLI loads it.
Each tool lists its operations, in the order the tool access screen shows them, and each operation the condition on the call's arguments under which the call does it:

- `{ "present": "labels" }`: the argument is present, whatever its value;
- `{ "equals": { "argument": "state", "words": ["closed"] } }`: the argument's value is one of the words, trimmed and in any letter case;
- `{ "all": [...] }`, `{ "any": [...] }` and `{ "not": ... }`: all, any or none of other conditions.

A call does every operation whose condition holds.
A call of a tool with operations that matches none is the unknown operation, and so is a call that matches the tool's optional `unknown` condition, such as a `state` with a word the tool does not have.
A tool not in the data does one thing and yields no operations.
A value is only ever compared with the words its condition lists, and the answer holds only operation names, so no other argument value is read or kept.
Argument names and words are written trimmed and in lower case, and no operation is named `unknown`.

GitHub's `issue_write` creates an issue with `method: create`, and with `method: update` closes or reopens it from `state`, and assigns, relabels or edits it from the arguments present; an update with none of them edits.
To add a tool every Connection knows, add its entry to the file: the gate, the tool access screen and the CLI all read the same data, with no code change.

A Connection's Template can also supply the operations of its own MCP server's tools, as data in the same format, in its `toolOperations` field.
The registry checks them against `ToolOperationsDefinition` when it loads the Template, and a definition the schema refuses, or one on a Template that makes no MCP Connection, fails the load with the Template's id in the error.
A Connection's operations are the shipped ones with its Template's own over them (`shippedToolOperationsWith`): a tool the Template defines takes the Template's operations in place of any shipped ones of that name, for that Template's Connections only, and every other tool keeps what ships.
A Connection whose Template defines none, a custom MCP server's included, gets the shipped operations alone.
A Template for a ticket server could define its `ticket_write` this way:

```ts
toolOperations: {
  ticket_write: {
    operations: [
      { name: "resolve", when: { equals: { argument: "action", words: ["resolve"] } } },
      { name: "comment", when: { present: "comment" } },
    ],
  },
},
```

Each user of operations reads the Connection's own.
The gate reads a call by the operations of the Connections that decide it: the named Connection's and each channel-limited grant's on the host, else every operation any of the Agent's Connections on the host reads, as each operation is decided and the strictest wins.
A Connection's view carries them as `toolAccess.operations`, the names of each tool's operations in order, which the tool access screen and the CLI show and check flags against; the api-server refuses a rule of an operation the Connection does not read.
A custom MCP Connection carries no operations of its own: its owner would choose how its calls are read.

An operation with its own rule takes it, and an operation without one follows its tool's rule.
The unknown operation has no rule of its own: it takes the stricter of its tool's rule and the rule for every other tool, as a tool the server adds later does.
A call that does several operations takes the strictest of their rules, so each must be allowed: block beats ask, and ask beats allow.
A rule of an operation equal to its tool's rule is not stored, and a rule of an operation nothing reads from a call is refused.
The tool access screen expands such a tool into its operations, each with the same control as a tool, and `dam connection scope --agent` sets one with `--operation issue_write.close=block`.

### At the gateway

The gateway reads the request body on the Connection's MCP host and finds the tool calls ([security-and-credentials](security-and-credentials.md#the-egress-gate)).
A request that names one Connection gets that grant's rules; any other request gets, for each tool, the strictest rule among the Agent's grants on the host.
A grant limited to some Slack channels is checked first, in the api-server, before the policy is asked ([connections](connections.md#channel-limit)). The policy's data holds a Connection only on its own MCP server's host. A limited grant that the channel limit places on another host keeps its own tool rule there, read from its rows in the api-server.
A blocked tool is refused with an error the agent can read.
When a rule of one operation decided the call, the error, the approval card in the app and in Slack, and the refusal of a held call name that operation ("the close operation of the tool "issue_write""), the strictest when the call does several; a call decided as the whole tool is named by its tool alone.
The texts cite the rule, never how the decision is made.
A call of a tool that asks becomes a **tool-call approval**, shown where network approvals show and also in Slack ([slack-owner-requests](slack-owner-requests.md)).
The owner answers approve once or deny once; nothing is remembered.
No answer within the hold window refuses the call.
A custom MCP server with no auth has no Secret, so the gateway does not read its requests, and every tool is allowed.

### The policy

An OPA sidecar in the api-server's pod decides each tool call, with one fixed policy the chart ships (`helm/policy/tool_access.rego`).
The rules are data, not code: the api-server pushes the tool rule rows, a Connection's mode rows with the Connection and a grant's rows with the grant.
Each Connection also carries what the database does not hold: its MCP host, its Template's default mode and its read tools.
The policy answers allow, ask or deny, with its reason, the rules that gave the verdict, and the data version it used.
The database stays the source of truth, and still says which grants limit a request; the policy says what each tool call gets.
Its table tests run in OPA itself (`mise run //helm:check:policy`).

The api-server keeps the sidecar's copy in step.
It pushes the full data on start and every 30 seconds.
It pushes again after every write that can change a decision: a tool rule, a grant, a Connection's host or tool list, or a removed Connection.
Each change takes a new data version, larger than every earlier one, and the gate refuses a decision from an older version.
A sidecar that restarted empty is filled again as soon as a decision finds no data.

Ask once asks as ask always does, until remembered answers exist.
The gate sends each call's operations in the policy's input, and asks once for each tool and set of operations in a body; the people the Agent acts for are sent empty for now.

## Guarantees

- A new grant never starts looser than its Connection's tool mode.
- Only the Connection's owner sets a grant's tool access, and every change is written to the security log.
- The gateway reads which grants limit a request on every request, with no cache; an access it cannot read blocks every tool.
- A tool call the policy cannot decide is refused with a retry: the sidecar unreachable, no decision, or a decision from data older than the last change.
- Approve once sends at most one call, and only while the Agent still holds the Connection.

## Related

- [connections](connections.md): Connections, grants and their MCP servers.
- [security-and-credentials](security-and-credentials.md): the egress gate that runs the tool-access step.
- [slack-owner-requests](slack-owner-requests.md): how a tool-call approval reaches the owner in Slack.
