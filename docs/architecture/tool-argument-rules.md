# Tool argument rules

Last verified: 2026-12-24

A [tool rule](connections.md#tool-access) covers every call of a tool.
An **argument rule** covers some of its calls, chosen by their arguments.
So an owner can let an Agent edit an issue and still block the call that closes it.
This page is for anyone who changes how a tool call is decided, or how an owner writes such a rule.

## How it works

### What a rule says

An argument rule holds `matchExpressions` and a tool rule: allow, ask or block.
The form and the meaning are those of a Kubernetes node affinity.
Every expression of a rule must hold, and any rule of the tool may match.

An expression reads one argument of the call, its `key`.

| Operator       | Holds when                                                       |
| -------------- | ---------------------------------------------------------------- |
| `In`           | the argument is one of `values`                                  |
| `NotIn`        | the argument is none of `values`, or the call does not carry it  |
| `Exists`       | the call carries the argument, whatever its value, null included |
| `DoesNotExist` | the call does not carry the argument                             |

An argument can be a list, such as the labels of an issue.
Kubernetes has no lists there, so the operators for them have the names and the meaning of Kyverno's.
Unlike Kyverno's, they compare exactly, without wildcards or ranges.

| Operator   | Holds when                               |
| ---------- | ---------------------------------------- |
| `AnyIn`    | some item of the list is in `values`     |
| `AnyNotIn` | some item of the list is not in `values` |
| `AllIn`    | every item of the list is in `values`    |
| `AllNotIn` | no item of the list is in `values`       |

An empty list satisfies `AllIn` and `AllNotIn`.
To leave it out of an `AllIn`, add an `AnyIn` with the same values.
A single value counts there as a list of one.

These four read the list the call carries.
For a missing argument, a null or an object there is no list, so none of them holds, unlike `NotIn`.
So an Agent avoids a block with `AnyNotIn` or `AllNotIn` when it leaves the argument out.
To hold it to the items you expect, let the tool ask or block, and allow those with `AllIn`.

A rule says nothing about an argument it does not name.
So a rule that allows a repository allows every call for that repository, whatever else the call carries.

### Which rule a call gets

A call that no argument rule matches gets the tool's rule.
A call may leave `arguments` out or send null.
Where a grant limits tools, a call that sends anything else there but an object is refused, since MCP allows nothing else.
Of the argument rules that match, the strictest wins, in any order.
A Restricted Agent's write still asks where an argument rule would allow it ([restricted-agent-connections](restricted-agent-connections.md#every-write-through-a-tool-asks)).

### Values are compared exactly

A value matches only when it is the same value of the same type.
"Closed" is not "closed", and the number 42 is not the text "42".
A list equals no value, so `In` and `NotIn` are not for lists.
An object equals no value either, so a rule can only ask whether the call carries it.
A rule cannot name a whole number above 9,007,199,254,740,991, about 16 digits.
JavaScript would round it, so it is refused when the rule is saved.
Longer IDs work when they are sent as text.
Fractions are compared to about 16 digits.
Nothing judges what a text means, and nothing guesses how a server reads it.

An Agent can write a value another way, and the server may take it for the same.
So a block stops only the exact value it names.
A call with another spelling gets the tool's rule, unless another argument rule matches it.
If that matters, let the tool ask, and allow the values you expect.
An unexpected spelling then waits for the owner.
An allow with `NotIn`, `AllNotIn` or `AnyNotIn` has the same gap, because another spelling is not among its values.

The web app says so about values where an owner writes such a rule.

### Names are read the ways a server may read them

A rule names an argument as the tool does, in plain ASCII.
Servers match the names of a call in one of three ways.
Most match them exactly, Go's standard JSON reader in any letter case, and its v2, for a field marked `case:ignore`, also ignores dashes and underscores.
The policy cannot know which, so it reads the call all three ways, and the strictest rule wins.
So a block on `state` also stops `State`, and an allow on `draft` does not let `Draft` through: there the tool's rule holds.
A call may carry two names that one reading cannot tell apart, such as `pull_number` and `pullNumber`.
Where a rule reads that name, the call is blocked, since no one can say which of them a server reads.
A call that sends its arguments under a key other than `arguments`, such as `Arguments`, is blocked where the tool has argument rules.
A server that accepts other names in its own code, such as aliases, is not covered.

### Where it lives

The rules are part of the grant's tool access, in the entry of their tool.
A tool without argument rules is stored as before.
The Rego policy of the api-server decides them with the rest of tool access.
The gate sends the policy the arguments, an object or a list inside a list without its content, and decides nothing itself.

The web app offers the arguments the server lists at that moment.
They are not stored, and an owner can type a name the server does not list.

## Guarantees

- An argument rule applies only to a call for which every one of its expressions holds exactly, in one of the ways a server may read the call's names.
- A refusal and the log name the arguments a rule reads, never a value of the call.
- A call blocked for how it spells its names or its arguments key is told so, and how to send it again.
  The owner's rules still decide the call sent again.
- A tool without argument rules is decided as if there were none.
  The one exception: a call whose `arguments` are neither an object nor `null` is refused on any Connection that limits tools.

## Related

- [connections](connections.md): Connections, grants and tool access.
- [restricted-agent-connections](restricted-agent-connections.md): tool access of a Restricted Agent.
- [slack-owner-requests](slack-owner-requests.md): where an owner answers a call that asks.
