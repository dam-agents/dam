# Policy decisions

Last verified: 2026-12-16

The company rules and the agent policy rules decide the tool calls of Agents with Sentry on, together with the tool rules.
For such an Agent every grant on an MCP host is asked about, an allow-all one included.
This page gives the order in which the rules decide, and what a refusal says.

## How it works

### The order

The policy decides each operation of a call in this order, and the strictest outcome over the call's operations decides the call, as for the tool rules alone:

1. The base is the tool rules: the operation's own rule, else its tool's, else its group's Default.
   A grant with no access of its own follows the Connection's tool mode instead.
   Ask always, Ask once and remembered answers apply as on [tool-access](tool-access.md).
2. Every grant that covers the operation, from the company policy or the agent policy, opens it as allowed.
   It does so when every person the Agent acts for holds one of its roles.
3. A rule a person set, of the operation or of the tool it follows, still stands when it is stricter than the result.
   A group rule does not stand over a grant, also one a person set to Block.
4. Every restrict, from either policy, that covers the call refuses it when any person the Agent acts for holds none of its roles.

So a restrict always beats a grant.
A company restrict binds every Agent, and an agent policy's grant never loosens it.
An agent policy's restrict narrows even the company's grants for its Agent.
Nobody at all behind the call gets no grant and is refused by every restrict that covers it.

A grant covers the operation it names, or every operation of the tool it names whole.
Where it names no operation, it covers every call of the Agent.
A grant of one operation never opens the unknown operation, which could be another one.
A restrict of one operation also covers the unknown operation of its tool, which could be that operation.
A grant with no access of its own, which follows the Connection's tool mode, is opened only when every operation of the call is.
An operation a grant opens is allowed outright, so it is not asked about and no remembered answer applies to it.
An ask the result keeps asks as before.

### What a decision says

A tool rule's own deny keeps its reason.
An allow, an ask or a remembered allow that a restrict refuses becomes a deny, the company's restrict named before the Agent's own.
A refusal by a company restrict quotes the policy's sentence and names the person.
An example is `the company security policy says: "Only testers may close issues." and alice does not hold tester`.
Where nobody signed in is behind the call, the refusal says so.
It also says only an Operator changes the policy.
A refusal by an agent policy's restrict quotes it the same way, as `the agent's policy says: "Only testers label issues from this agent." and alice does not hold tester`.
It says only the agent's owner changes it, in the agent's General settings.
The decision of a call a grant opened names the grant, its policy and its sentence.

### The policy's data

The rules go to the policy's data with the tool rules.
The company's go under `company`, each Agent's own under `agent_policies`, and the Agents that have Sentry on under `sentry_agents`.
A new data version is pushed on a write of either policy's rules, a deleted Agent's policy, a change of an Agent's Sentry switch, or a new sub-agent or App.

## Guarantees

- A restrict always beats a grant, and a grant never opens what a person's stricter rule of the tool or the operation keeps.
- The company rules and the agent policy rules decide only Agents with Sentry on.
- They decide only the calls the gateway reads: a Connection with no credential is not under them ([call-attribution](call-attribution.md#where-the-token-goes)).

## Related

- [tool-access](tool-access.md): the tool rules that are the base of every decision.
- [company-security-policy](company-security-policy.md) and [agent-policy](agent-policy.md): where the rules come from.
- [call-attribution](call-attribution.md): the people the Agent acts for, whose roles the rules read.
- [data-check](data-check.md): the check that runs once the policy allows a call.
