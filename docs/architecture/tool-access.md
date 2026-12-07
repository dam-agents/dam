# Tool access

Last verified: 2026-12-06

**Tool access** is what one Agent may do with one MCP Connection's tools; it belongs to the grant.
Each tool has a **tool rule**: allow sends the call, ask holds it for the owner, and block refuses it.
The gateway enforces it on the Connection's MCP host; a policy in the api-server's OPA sidecar decides each call.

## How it works

### Tool rules

A grant holds one rule for the read tools, one for every other tool, and any tool's or operation's own rule.
A tool the server adds later follows the every-other-tool rule.

Tool rules are stored in their own table, one per row, not on the grant or the Connection.
A row names an Agent, a Connection, and a group of tools (the read tools, or every other tool) or one tool.
A row of one tool can also name one operation of that tool.
Its mode is allow, ask always or block, its origin who set it; ask once is reserved for later.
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

A tool's operations are data: `tool-operations.json` in `api-server-api`, keyed by tool name.
The api-server, the UI and the CLI check it against `ToolOperationsDefinition` on load.
Each tool lists its operations in screen order, each with the condition on the arguments under which a call does it:

- `{ "present": "labels" }`: the argument is present, whatever its value;
- `{ "equals": { "argument": "state", "words": ["closed"] } }`: the argument's value is one of the words, trimmed and in any letter case;
- `{ "all": [...] }`, `{ "any": [...] }` and `{ "not": ... }`: all, any or none of other conditions.

A call does each operation whose condition holds.
A call that matches none is the unknown operation.
So is a call that matches the tool's optional `unknown` condition, such as a `state` word the tool lacks.
A tool not in the data yields no operations.
A value is only compared with its condition's words, and the answer holds only operation names: no other value is read or kept.
Argument names and words are written trimmed and lower case; no operation is named `unknown`.

GitHub's `issue_write` creates an issue with `method: create`.
With `method: update` it closes or reopens from `state`, and assigns, relabels or edits from the arguments present; an update with none edits.
To add a tool every Connection knows, add its entry to the file.
The gate, the tool access screen and the CLI all read it, with no code change.

A Template can also supply the operations of its MCP server's tools, in the same format, in its `toolOperations` field.
The registry checks them against `ToolOperationsDefinition` when it loads the Template.
A definition the schema refuses, or one on a Template with no MCP Connection, fails the load, naming the Template's id.
A Connection's operations are the shipped ones with its Template's own over them (`shippedToolOperationsWith`).
A tool the Template defines takes the Template's operations in place of the shipped ones, for that Template's Connections only; every other tool keeps what ships.
A Connection whose Template defines none, a custom MCP server's included, gets the shipped ones alone.
A ticket server's Template could define `ticket_write` so:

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
A grant limited to some Slack channels is checked first, before the policy is asked ([connections](connections.md#channel-limit)). The policy's data holds a Connection only on its own MCP server's host.
Where the channel limit places a limited grant on another host, the api-server applies the grant's own tool rule and refuses a tool it has operation rules for.
A blocked tool is refused with an error the agent reads.
When a rule of one operation decided the call, the texts name that operation ("the close operation of the tool "issue_write""), the strictest when the call does several.
Those texts are the error, the approval card in the app and in Slack, and the refusal of a held call.
A call decided as the whole tool is named by its tool alone.
The texts cite the rule, never how it was decided.
A call of a tool that asks becomes a **tool-call approval**, shown with network approvals and in Slack ([slack-owner-requests](slack-owner-requests.md)).
The owner approves once or denies once; nothing is remembered.
No answer within the hold window refuses it.
A custom MCP server with no auth has no Secret, so the gateway does not read its requests; every tool is allowed.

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

Ask once acts as ask always until remembered answers exist.
The gate sends each call's operations in the policy's input, and asks once for each tool and set of operations in a body.

### The people the Agent acts for

The policy's input names the people the Agent acts for, so a rule can depend on the person who asked.
A call is decided for the people of the Session that made it, not for every open turn of the Agent.
They come from the chat relay's record of open turns, kept per Session, which the gate reads in the same process ([agent-editors](agent-editors.md#who-did-what)): the Sender of each running prompt of that Session, and anyone who steered it.
Each person is their Keycloak username and the realm roles in the token they signed in with, which the api-server verified when the relay socket opened.
A sign-in with an API key carries no realm roles.

The runtime gives each Session an opaque **Session reference**.
A Connection's call names its Session by the **Session token**, in the header `x-platform-session-token`, never by the plain reference.
The token is a JWT signed with HMAC-SHA256 that names the Agent, the Session reference and when it was issued.
The api-server signs it with a key only it holds, the install Secret `<release>-apiserver-session-tokens`, which the chart generates and keeps across upgrades.
The runtime asks for a Session's token on the Agent's own harness route (`sessionTokens.v1.issue`), which the mesh admits only from that Agent's gateway, and the api-server signs it for the Agent the route names.
A harness reads an entry's headers once for the life of a Session, so the token is per Session, not per turn, and has no expiry.
The runtime waits for it before it sends the Session's `session/new`, `session/load` or `session/resume`, and frames to the harness after that one wait behind it, in order; when the api-server gives none within five seconds, the Session starts without one.

Every Connection's entry the runtime writes carries the token, and the platform's own entry carries the plain reference, which the platform's own MCP server reads for its tools.
A harness that takes MCP servers in its `session/new`, `session/load` and `session/resume` gets every entry there with its header, and a harness whose entries name variables, as Pi's do, gets the reference on the platform's entry of its file and the token on every Connection's, filled in per Session.
Bob lets its own file outrank a Session's entries, so its chat process hides from the file every entry the runtime wrote, as it hides the platform's own.
The gateway's check hands the token to the gate, and each Connection's chain removes it, and the reference, before the call goes upstream, so the server the Connection names never sees either.

The gate checks the token's signature and that its Agent is the calling Agent, then asks the Agent's runtime which Session its reference names (`sessions.byRef`) and keeps the answer.
A call with no token, a malformed, altered or wrongly signed one, one signed for another Agent, one whose reference the runtime does not know or cannot answer for, a scheduled run's or a channel turn without a signed-in Sender acts for nobody, and gives people null, even while someone's turn is open in another Session.
The gate never reads a plain reference for a Connection's call, so a reference a call claims decides nothing.

The token keeps a call from naming a Session it was not given: nobody can guess one, alter its reference to another Session's or its Agent to another Agent, or make one without the api-server's key.
It does not separate the Sessions of one Agent from each other.
They share the Agent's machine, so a process there can read the tokens of all its Sessions, and can ask the Agent's harness route for the token of any reference it knows.
So this attributes calls correctly for an Agent that behaves, and it is not a boundary between Sessions of one Agent.
No rule reads the people yet.

## Guarantees

- A new grant never starts looser than its Connection's tool mode.
- Only the Connection's owner sets a grant's tool access; every change goes to the security log.
- The gateway reads which grants limit a request on every request, uncached; an access it cannot read blocks every tool.
- A call the policy cannot decide is refused with a retry: sidecar unreachable, no decision, or a decision from data older than the last change.
- Approve once sends at most one call, only while the Agent still holds the Connection.
- The people the Agent acts for are the Senders the relay stamped and the realm roles of their verified sign-in, never a Sender the client claims.
- A Connection's tool call is decided for the people of a Session only when it carries a Session token the api-server signed for the calling Agent; any other call acts for nobody.

## Related

- [connections](connections.md): Connections, grants, their MCP servers.
- [security-and-credentials](security-and-credentials.md): the egress gate running the tool-access step.
- [slack-owner-requests](slack-owner-requests.md): how a tool-call approval reaches the owner on Slack.
