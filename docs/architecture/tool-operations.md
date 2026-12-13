# Tool operations

Last verified: 2026-12-13

A tool that does several things through its arguments is decided per **operation**, and its operations are data.
This page is how that data is written, what ships, and how a Template adds its own.
How a call's operations are read and decided is in [tool-access](tool-access.md#operations-within-a-tool).

## How it works

### The shipped definitions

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

### A Template's own operations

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

## Guarantees

- A definition the schema refuses never loads: the shipped file is checked on load, and a Template's fails its Template's load.
- Only operation names are kept from a call's arguments; no other value is read or kept.

## Related

- [tool-access](tool-access.md): the tool rules, how a call's operations are read and decided.
