# Access

Last verified: 2026-12-30

Access decides who may do what on the platform, in the words of Google Cloud IAM.
A **principal** proves itself with a **credential** and asks for one **permission** on one **resource**.
The **roles** it has there give permissions, and the credential's scopes may narrow them.
One pure function answers every request, and one enforcement point asks it before any service runs.

## How it works

### Principals and credentials

A principal is a user or an Agent.
An Agent is a principal of its own, like a service account, inside its owner's account.
A Platform Operator and an Agent Editor are users with a role, not principals of their own kind.
People in a channel, and text an Agent reads, act through the Agent and are no principal.

A credential proves a principal:

- A **sign-in** proves a user.
  It carries the user's email only when the identity provider marked it verified, so only a sign-in matches an [Editor List](agent-editors.md).
- An **API key** a person made proves that person, with no email.
- A key made for one Agent proves that Agent, inside its owner's account.
  The platform issues one to an Agent, and a person may make one for an Agent they own.

### Resources

Resources form one tree: the install, then each account, then the account's Agents, then each Agent's sub-agents.
An account's id is never its owner's user id.
What **holds** an Agent is the next resource up: its parent for a sub-agent, its account for any other Agent.
Every other record, such as a Schedule, an Egress Rule, an App, an artifact or an Approval, belongs to one Agent or to the account.
The server reads which from the record, never from the request.

### Permissions and roles

A permission reads or manages one thing, written `thing:read` or `thing:manage`.
Managing a thing includes reading it.
Making and deleting a thing is managing what contains it.
So `agents:manage` on an account makes, renames and deletes its Agents, and on an Agent its sub-agents.
A few permissions, such as making keys, are used only by a person signed in; no key holds them.

A role is a fixed set of permissions a principal has on a resource, from a relationship the platform stores:

| Role          | Who                                   | On                            | Gives                                                                                                                      |
| ------------- | ------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `owner`       | the account's user                    | the account and all it holds  | every permission but managing the install                                                                                  |
| `editor`      | a person on an Agent's Editor List    | that Agent and its sub-agents | working with it as its owner does, its sub-agents included, leaving the list                                               |
| `agent`       | an Agent                              | itself                        | reading itself, managing its own work and its sub-agents                                                                   |
| `parentAgent` | an Agent                              | its sub-agents                | reading them, driving their work, and granting them Connections, network rules and a spend limit ([granting](granting.md)) |
| `viewer`      | a person or Agent a share list names  | that App or artifact          | opening it, or reading it at its share link                                                                                |
| `contributor` | an Agent an artifact's list lets edit | that artifact                 | publishing a new version of it                                                                                             |
| `admin`       | a Platform Operator, signed in        | the install                   | managing the install                                                                                                       |

Nobody holds the `editor` role on an Agent that acts as its owner on this install, whatever its Editor List says ([agent-editors](agent-editors.md#an-agent-that-acts-as-its-owner)).
Only `owner` reaches down the tree, and a role on an Agent covers its Apps and artifacts.
An Agent has a role only on Agents of its own account, and elsewhere only what a share list gives.
No role an Agent can have gives it more to reach: no host, secret, Connection, money, or person who can make it act.
The one thing an Agent makes is a sub-agent, and the service that makes it bounds it ([sub-agents](sub-agents.md)).

### Share lists

A name on a share list is `viewer` on what it shares: an App, all of an Agent's, or a restricted artifact.
In the API, only calls for [artifacts shared with an Agent](shared-artifacts.md) ask it.
A live interactive page lets its viewer make the Agent act.

### Sub-agents

A [sub-agent](sub-agents.md) is an Agent with a stored parent, another Agent of the same account.
The parent has the `parentAgent` role on it, and an editor of the parent is an editor of it, unless the parent acts as its owner.
An App's parent is the Agent it belongs to.
Disabling and enabling an Agent is `availability:manage`, which only the owner and editors hold, so no Agent disables or enables one.

### API keys

A key never adds to its principal; its scopes only narrow what the roles allow.
A key stores its scopes as permission names.
A person's key holds one list.
An Agent's key holds two: one on its Agent, and one on that Agent's sub-agents.
A key is made with only what it can ever use, or it is refused, naming the first permission out of place:

- no key names a permission only a sign-in may use;
- an Agent's key names one Agent its maker owns;
- on that Agent, only what the `agent` role includes, and on its sub-agents only what the `parentAgent` role includes.

The key the platform issues to an Agent holds every read of its roles, `agent` on itself and `parentAgent` on its sub-agents, and the [switches](grant-scopes.md#the-switches-of-the-agents-key) its grant lists.
Only the platform marks a key so; a person's key and a key a person makes for an Agent never carry the mark.
A stored name that is not a permission of the table allows nothing.
Deleting an Agent revokes every key made for it.

### The enforcement point

Every API procedure declares the one permission it needs and the kind of resource it acts on:

- one Agent, named by the input, or by a record of it such as a schedule id;
- what holds one Agent, its parent or its account, for renaming and deleting it;
- the caller's Agents, for a list across them;
- the caller's account;
- the install.

A procedure that only needs a read permission is never a change.

The enforcement point resolves the resource from the records and asks the decision.
Allowed, it builds the request's access: who acts, the account it uses, and which Agents it reaches.
The owner reaches every Agent of the account; any other role reaches only the Agents the call named.
Its API key reaches no [Restricted Agent](restricted-agents.md#who-acts-on-it).
A list across Agents reaches, for an Agent, itself and each sub-agent its role there allows the permission on.
The services are composed for that account, and attribution names who acts.

HTTP routes and file transfers use the same decision.
A call into an Agent's own runtime needs `sessions:manage`, and each runtime procedure it names its own permission too.
Listing an Agent's Sessions needs `sessions:read`; renaming or messaging one, `sessionMessages:manage` ([sessions](sessions.md#messages-between-sessions)).
Asking its owner for a secret or a network rule needs `ownerRequests:manage`.
A runtime procedure the server does not list needs `terminal:manage`, full control of its machine.
A socket to an Agent (chat, runtime, browser) is decided when it opens, and its every runtime call is screened.
It is decided again every minute; a refusal or failure closes it.
A link between two machines opens on a ticket this decision gives an Agent for `terminal:manage`, and is decided again the same way ([sub-agents](sub-agents.md#entering-a-sub-agents-machine)).
The [App gate](apps.md) and the [share host](artifact-library.md) ask the same decision.

### Not found and forbidden

A record that does not exist, one the caller has no role on, and records of two accounts in one call are all answered **not found**.
The [Public Agent Page](public-agent-page.md) is outside these rules: it shows an Agent its owner put in a channel, and nothing else.
A role that lacks the permission, or a key whose scopes do not name it, is answered **forbidden**, with a sentence naming the permission.
So is a rename or delete by a caller with no role on the Agent's holder.

### The audit trail

Every refusal is a security record naming the principal, the permission, the resource and the reason.
A **not found** record also names its cause: `missing`, `noRole` or `twoAccounts`, which the caller never reads.
So is every allowed change made through a role other than `owner`, naming the role and the account's owner ([logging](logging.md)).

## Guarantees

- Every API procedure declares exactly one permission and one resource kind; none is reachable without.
- One function decides every request, the same for API calls, HTTP routes, proxies and sockets.
- No service runs for a request before its access is decided.
- A credential never adds to what its principal's roles give.
- No key ever holds a permission only a sign-in may use.
- An Agent never has a role on an Agent of another account, and elsewhere only `viewer` or `contributor`.
- An Agent never renames or deletes itself, its parent or a sibling.
- A refusal for no role reads exactly like a record that does not exist.

## Known limits

- A subscription is decided when it starts; it keeps running after a role is taken away until it is closed.
- The usage inspector and the Slack installer are gated by identity-provider roles, outside this model.

## Related

- [agent-editors](agent-editors.md): the Editor List and what an editor sees.
- [sub-agents](sub-agents.md): the stored parent, and what a new sub-agent holds.
- [security-and-credentials](security-and-credentials.md): sign-in, API keys and operators.
- [logging](logging.md): the security records.
- [cli](cli.md): how the CLI signs in and uses keys.
