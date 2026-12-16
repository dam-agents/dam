# Tool operations

Last verified: 2026-12-14

Some MCP tools do several things through their arguments, and tool access decides such a tool per **operation**.
GitHub's `issue_write` closes, reopens, assigns, relabels, edits or creates an issue.
So an owner can let an Agent relabel issues and block closing them.
This page says how a call's operations are read, where they are defined, and which rule each one takes.

## How it works

### Reading a call's operations

The api-server reads a call's operations from the shape of its arguments only (`readToolOperations` in `api-server-api`).
It looks at which arguments are present, and whether an argument such as `method` or `state` holds one of a few words.
Those words choose what the tool does, never what an issue says.
A call that does several operations yields all of them, and a shape nothing knows is the **unknown operation**.

### Operations as data

A tool's operations are data, not code: `tool-operations.json` in `api-server-api`, keyed by tool name.
The api-server, the UI and the CLI check it against the `ToolOperationsDefinition` schema when they load it.
Each tool lists its operations, in the order the tool access screen shows them.
Each operation names the condition on the call's arguments under which the call does it:

- `{ "present": "labels" }`: the argument is present, whatever its value;
- `{ "equals": { "argument": "state", "words": ["closed"] } }`: the argument's value is one of the words, trimmed and in any letter case;
- `{ "all": [...] }`, `{ "any": [...] }` and `{ "not": ... }`: all, any or none of other conditions.

A call does every operation whose condition holds.
A call of a tool with operations that matches none is the unknown operation.
So is a call that matches the tool's optional `unknown` condition, such as a `state` with a word the tool does not have.
A tool not in the data does one thing and yields no operations.
A value is only ever compared with the words its condition lists, and the answer holds only operation names.
So no other argument value is read or kept.
Argument names and words are written trimmed and in lower case, and no operation is named `unknown`.

GitHub's `issue_write` creates an issue with `method: create`.
With `method: update` it closes or reopens the issue from `state`, and assigns, relabels or edits it from the arguments present.
An update with none of them edits.
To add a tool every Connection knows, add its entry to the file.
The gate, the tool access screen, the CLI and Sentry's `operations` all read the same data, with no code change.

### A Template's own operations

A Connection's Template can also supply the operations of its own MCP server's tools, as data in the same format, in its `toolOperations` field.
The registry checks them against `ToolOperationsDefinition` when it loads the Template.
A definition the schema refuses fails the load with the Template's id in the error.
So does a definition on a Template that makes no MCP Connection.
A Connection's operations are the shipped ones with its Template's own over them (`shippedToolOperationsWith`).
A tool the Template defines takes the Template's operations in place of any shipped ones of that name, for that Template's Connections only.
Every other tool keeps what ships.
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
The gate reads a call by the operations of the Connections that decide it: the named Connection's and each channel-limited grant's on the host.
Where no Connection is named, it reads every operation any of the Agent's Connections on the host reads, as each operation is decided and the strictest wins.
A Connection's view carries them as `toolAccess.operations`, the names of each tool's operations in order.
The tool access screen and the CLI show them and check flags against them.
The api-server refuses a rule of an operation the Connection does not read, and Sentry's `operations` are the Connection's.
A custom MCP Connection carries no operations of its own.
Its owner would choose how its calls are read, and so which operation a company rule naming one covers.

### The rule of an operation

An operation with its own rule takes it, and an operation without one follows its tool's rule.
A rule from the description is not read where it decides looser than a rule a person set above it ([tool-rules-from-description](tool-rules-from-description.md)).
The unknown operation has no rule of its own.
It takes the stricter of its tool's rule and the rule for every other tool, as a tool the server adds later does.
A call that does several operations takes the strictest of their rules, so each must be allowed: block beats ask, and ask beats allow.
A mode the owner chooses on a tool or an operation is stored as its own rule, since the owner chose it.
That holds also for one equal to what it would follow: its group's Default, or its tool's rule.
Only the Default choice removes a rule.
A mode equal to the description's rule of that scope is stored as the description's rule again ([tool-rules-from-description](tool-rules-from-description.md)).
A rule of an operation nothing reads from a call is refused, and a grant holds at most 500 rules of tools and operations.
The tool access screen expands such a tool into its operations, each with the same control as a tool.
`dam connection scope --agent` sets one with `--operation issue_write.close=block`.

## Guarantees

- A call's operations come from the shape of its arguments: no argument value is read or kept beyond its comparison with a condition's words.
- A call that does several operations takes the strictest of their rules.
- A definition the schema refuses never loads: the shipped file is checked on load, and a Template's fails its Template's load.

## Related

- [tool-access](tool-access.md): the tool rules of a grant, and how the gateway and the policy decide a call.
- [company-security-policy](company-security-policy.md): company rules that name operations.
- [connections](connections.md): Connections, Templates and their MCP servers.
