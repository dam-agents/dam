# Sub-agents

Last verified: 2026-12-09

A **sub-agent** is an ordinary Agent with a stored **parent**, another Agent of the same account.
An Agent makes, lists, renames and deletes its own sub-agents with the `dam` CLI and its own key, through the same [access](access.md) decision as every other caller.
It also drives their work, as its owner and its editors do, from the CLI or the API.

## How it works

### The parent

The parent is recorded before the sub-agent exists, and it never changes.
The database itself refuses a second parent, a changed parent and a second level.
A sub-agent has no sub-agents, and an Agent that has some is no sub-agent.
Two writes that would nest together run one after the other, so one of them is refused.

The record holds no account.
A parent counts only while it exists in the sub-agent's own account, read on every request.
A record that names a parent in another account, or a parent that is gone, gives nobody a role and makes nobody pay.

### Who may do what

The record is where two roles come from:

- the parent has the `parentAgent` role on the sub-agent;
- an editor of the parent is an editor of the sub-agent.

An [Environment](environments.md) has no record; the Agent it belongs to is its parent, with the same two roles.

What **holds** an Agent is its parent for a sub-agent, and its account for any other Agent.
Making a sub-agent is `agents:manage` on the parent the call names.
Renaming and deleting an Agent is `agents:manage` on what holds it.
The `agent` and `editor` roles include `agents:manage`, so an Agent and an editor manage the sub-agents of the Agent.
No Agent renames or deletes itself, its parent, a sibling or an Agent of the account, because it has no role on what holds those.
A list across Agents reaches, for an Agent, itself and its own sub-agents.

Everything inside a sub-agent is decided on the sub-agent, through `parentAgent`: its sessions, files and terminal, starting, stopping and restarting it, and its schedules.
A sub-agent holds nothing its parent does not, so none of this reaches more than the parent holds.
What the owner gives a sub-agent beyond that, its parent reaches too.
What binds a parent there is what the platform enforces outside the machine: network rules and their approvals, Connections, spend and every platform call.
Disabling and enabling an Agent is `availability:manage`, which no role of an Agent includes, so no parent enables a sub-agent a person disabled ([agent-disable](agent-disable.md)).

A sub-agent's [tool approval](tool-approval.md) is kept inside its machine.
A parent may write that machine's files, so the setting binds the sub-agent's own model and never its parent.
What a parent does there runs as its own tool calls, under its own tool approval.

### What a new sub-agent holds

An Agent's key can make a machine this way, so the create is closed.
It takes a name, a description, an avatar, a harness and a model, and refuses any other field.
The service decides the rest from the parent:

- the sub-agent runs on its parent's Template, and on its parent's harness unless the call names one;
- it holds one model provider, one its parent holds that runs its harness and model;
- a parent with no provider makes sub-agents with none, and the owner's default provider is never used;
- it holds the platform's own Connection as itself only when its parent holds it;
- it holds no other Connection, and starts with no network rule;
- it starts with its parent's web search control and its parent's tool approval.

A harness or a model that no provider of the parent runs is refused, and nothing is made.
Only the owner gives a sub-agent more than that, through the call that part already has.

What a sub-agent holds is a copy, taken when it is made.
A later change to its parent's Connections, scopes, web search control or tool approval does not reach it.
The platform's automatic grants skip a sub-agent: the owner's first provider and the install's shared provider go to Agents of the account only.
The web app says so on the Providers and network pages of a parent and of each sub-agent.
Switching a Connection or a provider off on a parent names the sub-agents that hold it, and offers to remove it from them too.
The platform's own Connection is left out of both: every sub-agent holds it as itself.

### Limits, spend and deletion

An Agent holds at most as many sub-agents as the install allows, ten by default.
The limit is counted in the same transaction as the parent record, so many creates at once cannot pass it.
A sub-agent pays as its parent: its calls count against its parent's [spend limits](spend-limits.md).
A sub-agent makes no [Environment](environments.md), so nothing an Agent makes has a machine below it.

Deleting an Agent deletes its sub-agents first, each through the same delete as any Agent.
It reads them in the parent's own account, so a wrong record deletes nothing of another account.
A parent that goes while its sub-agent is being made fails that create, and the new Agent is deleted.
The Agent Sweep forgets the records of Agents that are gone, and deletes no Agent.
A record younger than fifteen minutes is left alone, because its sub-agent may still be being made.

## Guarantees

- A sub-agent has one parent, in its own account, which never changes.
- Sub-agents are one level deep, whichever code writes the record.
- A new sub-agent holds no Connection its parent does not hold.
- No Agent disables or enables an Agent.
- An Agent never renames or deletes itself, its parent or a sibling.
- Deleting an Agent through the platform deletes its sub-agents.

## Known limits

- A child an Agent launched with the older tools ([invocations](invocations.md), [environments](environments.md)) has no stored parent, so its Driver has no role on it.
- A sub-agent has no spend limit of its own.
- A parent does not yet enter its sub-agent's machine through the link between machines; it opens the terminal through the api-server.
- The web app lists a sub-agent as an Agent of the account; only its settings pages name its parent.
- A parent removed outside the platform's delete leaves its sub-agents as Agents of the account, which only the owner manages.
- An Agent can learn that a name is taken in its account: a sub-agent with that name is refused.
- The limit counts the sub-agents an Agent holds now, not how many it made and deleted.

## Related

- [access](access.md): roles, permissions and the enforcement point.
- [agent-lifecycle](agent-lifecycle.md): create and delete of any Agent.
- [agent-editors](agent-editors.md): what an editor may do.
- [cli](cli.md): `dam agent create --parent`, `dam agent list`, `dam run`, `dam agent sleep` and `dam agent wake`.
