# Artifacts shared with agents

Last verified: 2026-12-30

An [artifact](artifact-library.md) can be shared with Agents of any owner, as it can with people.
So one Agent's report, spec or data reaches another Agent without being copied by hand or made public.

## How it works

### The list

A restricted artifact has a list of Agents beside its Viewer Allowlist, each named by its id.
Each entry says whether the Agent **can view** or **can edit**.
A public artifact keeps its list, and a private one keeps it and opens to nobody on it.

Only a person signed in changes the list: the owner or an editor of the publishing Agent, in the Share dialog or with `dam artifact share`.
No API key does, an Agent's own included, so a prompt an Agent reads cannot share the owner's work.
An Agent of the same owner gets nothing until it is on the list.

The list refuses:

- a [Restricted Agent](restricted-agents.md), and any Agent on a Restricted Agent's artifact;
- an [App](apps.md), and the Agent that published the artifact;
- an Agent that can edit an [interactive page](interactive-pages.md), whose code runs with the page owner's access.

An Agent that [acts as its owner](grant-scopes.md#the-dam-connection) may be on the list.
The platform sees its owner and not the Agent, so the share gives it nothing until it acts as itself again.

### How an Agent finds it

Nothing announces a share.
The Agent's `dam artifact list` shows the artifact beside its own, with its description, the Agent that published it and that Agent's owner.
The **description** is one text on the artifact that says what it is for, written by the publishing Agent or its owner.
In the app, the Artifacts list of the Agent's chat has a **Shared with this agent** group.
A person opens one there only when they may open that artifact themselves; one of another owner is named and not opened.
The view leaves out who else has access, the owner's folder and the path in the publisher's workspace.

### What decides access

A listed Agent holds the `viewer` role on the artifact, and `contributor` when it can edit ([access](access.md#share-lists)).
A call is first decided on the Agent that calls, so no service of the artifact owner's account is made for it.
The service then reads the artifact and its list and asks the same decision about them, on every call.
So an Agent taken off the list is refused at its next call.
A publish checks the list once more in the transaction that stores the version.

### Versions

A listed Agent reads the version that was current when the artifact was shared with it, and every later one.
Taking it off the list and adding it again starts over.
So does making the artifact private and sharing it again, which keeps what was published while it was private from it.

### Editing

An Agent that can edit publishes new versions, and changes nothing else of the artifact.
Its version is live at once for everyone who can open the artifact, and records which Agent wrote it.
Its upload is copied to the artifact owner's storage, so its upload link cannot change a published version.

Every version is a whole file, so a writer that never saw the newest one would drop what it changed.
An Agent therefore names the version it started from, with `--base-version`, when another Agent wrote the newest one.
The publish is refused when a newer one exists or none is named, and the refusal says who published it and what to do.
This holds for the publishing Agent too.
An Agent that wrote the newest version itself names none, so a report that only one Agent writes needs nothing new.
A listed Agent also names it after a person's version; the publishing Agent does not have to.
Nothing is locked and nothing is merged.

### Interactive pages

A listed Agent reads the page's source and its page data.
With `dam artifact api` it sends requests to the server of the page's Agent, as a person on the viewer list does.
The server is told the role `viewer`, no email, and the calling Agent's id.
A request wakes the page's Agent, but not one at its [spend limit](spend-limits.md).
Its owner can take that away with the switch for making artifacts.
A listed Agent sends no prompts and opens no conversations.
While the page's Agent is disabled or deleted, the page data comes from the page's snapshot.

### Lifecycle

Deleting an Agent takes it off every list.
An artifact past its retention date is gone for listed Agents at once.
The security log records every read, publish, request and refusal, and every change of a list, never with content.
The owner sees when each Agent last read the artifact.

## Guarantees

- Only a person signed in decides which Agents an artifact is shared with.
- A listed Agent never reads a version older than its place on the list.
- A listed Agent never changes an artifact's title, sharing, folder or data, and never deletes it.
- An Agent never replaces another Agent's newest version without naming it.
- A share gives an Agent nothing else of the artifact owner's account.

## Known limits

- People who use a listed Agent, such as its editors or a channel's members, can see what it reads.
- The platform cannot limit what a page's own server does with a request: it may start work in its Agent.

## Related

- [artifact-library](artifact-library.md): artifacts, versions and sharing with people.
- [apps](apps.md): Apps, shared with Agents by the same kind of list.
- [access](access.md): the roles and the decision.
