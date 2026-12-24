# Sub-agents

Last verified: 2026-12-24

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

An [App](apps.md) is a sub-agent too, with a record of its own, so the same two roles hold on it.

What **holds** an Agent is its parent for a sub-agent, and its account for any other Agent.
Making a sub-agent is `agents:manage` on the parent the call names.
Renaming and deleting an Agent is `agents:manage` on what holds it.
The `agent` and `editor` roles include `agents:manage`, so an Agent and an editor manage the sub-agents of the Agent.
No Agent renames or deletes itself, its parent, a sibling or an Agent of the account, because it has no role on what holds those.
A list across Agents reaches, for an Agent, itself and its own sub-agents.

Everything inside a sub-agent is decided on the sub-agent, through `parentAgent`: its sessions, files and machine, starting, stopping and restarting it, and its schedules.
A sub-agent holds nothing its parent does not, so none of this reaches more than the parent holds.
What the owner grants a sub-agent beyond that, its parent reaches too, and so does whoever steers the parent.
What binds a parent there is what the platform enforces outside the machine: network rules and their approvals, Connections, spend and every platform call.
A prompt a parent sends names the parent as its Sender, by its name ([agent editors](agent-editors.md#who-did-what)).
No Agent prompts itself or enters its own machine, since the `agent` role includes neither `sessions:manage` nor `terminal:manage`.
So no Agent answers its own tool approvals.
Disabling and enabling an Agent is `availability:manage`, which no role of an Agent includes, so no parent enables a sub-agent a person disabled ([agent-disable](agent-disable.md)).

A sub-agent's [tool approval](tool-approval.md) is kept inside its machine.
A parent may write that machine's files, so the setting binds the sub-agent's own model and never its parent.
What a parent does there runs as its own tool calls, under its own tool approval.

### Entering a sub-agent's machine

A parent opens SSH into its sub-agent's machine as `ssh sub-<id>`, by its agent id.
This is the **link between machines**: their [VM runner](vm-runner.md) joins the two directly, never through the api-server or the pod network.

A link opens only on a **link ticket**.
The parent's machine asks the api-server for one with the parent's own key (`dam agent link-ticket`).
The api-server gives it only when the access decision allows that Agent `terminal:manage` on the target.
So an Agent enters its own sub-agents and Apps, and no other machine.
A person's credential gets no ticket: a person has no machine.

A ticket names the dialing machine, the target and the key it was decided with.
The api-server takes the first and the last from the caller it authenticated, never from the request.
The ticket is signed with the runner's **ticket key**, which only the api-server and that runner hold.

The runner accepts a ticket once, within half a minute, and only from the machine it names.
It knows that machine from the socket the connection arrived on, not from the guest.
Only a connection that passed the check reaches the target's guest.

The runner keeps each open link, and the api-server decides each again every minute with the same Agent and key.
It does so at once when a key is revoked.
A link the decision no longer allows is closed on the runner, and so is one whose decision cannot be made.
A runner that cannot be reached keeps its links until it can, and is tried again on every sweep.
Its failure is logged once for each reason, not on every sweep.

An Agent without the platform's own Connection as itself holds no key.
It enters no machine, its own Apps included.

### What a new sub-agent holds

An Agent's key can make a machine this way, so the create is closed.
It takes a name, a description, an avatar, a harness and a model, and refuses any other field.
The service decides the rest from the parent:

- the sub-agent runs on its parent's Template, and on its parent's harness unless the call names one;
- it holds one model provider, one its parent holds that runs its harness and model;
- a parent with no provider makes sub-agents with none, and the owner's default provider is never used;
- it holds the platform's own Connection as itself only when its parent holds it;
- it holds no other Connection, and starts with no network rule;
- it takes its parent's web search control, tool approval and [restricted mark](restricted-agents.md).

A harness or a model that no provider of the parent runs is refused, and nothing is made.
Its parent or the owner grants it more ([granting](granting.md)).

What a sub-agent holds is a copy, taken when it is made.
A later change to its parent's Connections, scopes, web search control or tool approval does not reach it.
The platform's automatic grants skip a sub-agent: the owner's first provider and the install's shared provider go to Agents of the account only.
The web app says so on the Providers and network pages of a parent and of each sub-agent.
Switching a Connection or a provider off on a parent names the sub-agents that hold it, and offers to remove it from them too.

### In the web app and the CLI

The sidebar shows a sub-agent under its parent ([sidebar](sidebar.md#sub-agents)).
Its General page names its parent and what the parent may do.
Its General, Connections and Network pages, and its parent's, say the parent can use all it reaches.
Deleting an Agent names its sub-agents first, in the web app and in `dam agent delete`.

### In the chat

`dam agent create --parent` and `dam run` print a `platform://agent` link, which the parent pastes into its reply.
The chat shows it as an [Agent Card](chat-view.md#an-agent-the-reply-links-to).

### Limits, spend and deletion

An Agent holds at most as many sub-agents as the install allows, ten by default, its Apps counted among them.
A sub-agent pays as its parent: its calls count against its parent's [spend limits](spend-limits.md).
It also takes limits of its own ([granting](granting.md#a-spend-limit)).

Deleting an Agent deletes its sub-agents first, each through the same delete as any Agent.
It reads them in the parent's own account, so a wrong record deletes nothing of another account.
A parent that goes while its sub-agent is being made fails that create, and the new Agent is deleted.
The orphan sweep ([persistence](persistence.md#lifetime)) forgets the records of Agents that are gone, and deletes no Agent.

## Guarantees

- A sub-agent has one parent, in its own account, which never changes.
- Sub-agents are one level deep, whichever code writes the record.
- A new sub-agent holds no Connection its parent does not hold.
- No Agent disables or enables an Agent.
- An Agent never renames or deletes itself, its parent or a sibling.
- Deleting an Agent through the platform deletes its sub-agents.
- No link opens between two machines without a ticket the access decision gave for that link.
- A link ticket opens one link, once, from the machine of the Agent it was given to.
- No sub-agent or App opens a link into its parent, and no Agent into itself, a sibling or another Agent's machine.

## Known limits

- A link stays open while no api-server reaches its runner, or while the identity provider cannot say if its owner may act.
- A key revoked on another replica, or just after its ticket was given, closes its link at the next minute.
- An agent image from before link tickets opens no link until updated.
- A runner that restarts forgets its used tickets, so one can open a second link in its last seconds.
- The web app shows a sub-agent at the top level when the viewer does not list its parent.
- A parent removed outside the platform's delete leaves its sub-agents as Agents of the account, which only the owner manages.
- An Agent can learn that a name is taken in its account: a sub-agent with that name is refused.
- The limit counts the sub-agents an Agent holds now, not how many it made and deleted.

## Related

- [access](access.md): roles, permissions and the enforcement point.
- [agent-lifecycle](agent-lifecycle.md): create and delete of any Agent.
- [agent-editors](agent-editors.md): what an editor may do.
- [granting](granting.md): what a parent grants.
- [cli](cli.md): `dam agent create --parent`, `dam agent list`, `dam run`, `dam agent sleep`, `dam agent wake` and `dam agent link-ticket`.
- [vm-runner](vm-runner.md): the runner that checks a ticket and joins the two machines.
