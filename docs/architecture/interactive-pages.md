# Interactive pages

Last verified: 2026-12-28

An **interactive page** is an HTML [artifact](artifact-library.md) that talks to the Agent that published it.
It shows content the platform keeps for it, sends the Agent prompts, and shares live state with the Agent's own server.
The platform keeps a **snapshot** of each page, so a link shows the page's content even when the Agent sleeps, is disabled or is gone.

## How it works

### The bridge

An HTML artifact is declared interactive at creation.
The renderer injects a platform-owned bridge into the page without changing the stored HTML.
The page holds no credential: the host checks the sending frame and makes every call with the owner's identity.

- **Page data.** The page reads the content it shows from its page data, without the Agent ([page data](#page-data)).
- **A prompt.** A button can send a prompt into the open chat with the publishing Agent, through the normal chat path.
  Outside that chat, the page can ask for a Session of its own, one per owner and artifact, or one per named conversation.
- **A request.** A page can share state with its Agent through the **Artifact API**, an HTTP server the Agent runs on loopback in its sandbox.
  It works wherever the owner, or an editor of the Agent, opens the page in the app; an editor's prompt and requests carry the editor's name, as a viewer's do.
  The `api-server` reads the Agent from the artifact, never from the caller, so a page reaches only the Agent that published it.
  Every request names who is calling, owner or viewer, in headers the page cannot set.
  That identity tells the server whose data to serve and grants nothing, because every call runs under the owner's grant.
- **A conversation.** On a Sealed Page the owner can chat with the Agent from the page, in a [Page Conversation](page-conversations.md).
  The page lists the owner's chats with their titles, starts a new chat, or opens the one the owner picks.
  The page sends messages and reads the replies, the title of each step and the state, never a step's result.
  It works only for the owner, in the app, on the latest version.

The bridge tells the page whether it is live, so a page can hide controls that need the Agent.
A frame that has no browser storage of its own gets storage that the surrounding page keeps for it, per page.

A Session that a page's one-way prompt opens runs unattended, as a channel turn: nobody answers its permission prompts.
The owner gets a notice when their own page prompt opens such a Session, and the security log records every prompt without its text.
A Page Conversation is attended instead, so an approval there waits for the owner.
Past versions cannot send prompts or requests, nor chat.

### Page data

**Page data** is named pieces, such as text, JSON or images, that the platform keeps beside the page's versions.
The Agent writes them with `dam artifact`, with a version or on their own; writing pieces publishes no new version.
A piece holds at most 10 MB, and a page at most 50 MB in at most 1,000 pieces.
A page reads pieces by name, so it shows its content whether its Agent runs or not.
Anyone who may open a page may read all its pieces, so a public page makes its page data public.

### Snapshots

A **snapshot** is the HTML of one version and the page's pieces as they were at one moment.
The platform takes it, never the Agent, after a version is published or page data changes.
It waits until changes are quiet for 30 seconds, but at most 5 minutes after the first one.
It also takes one at once when the owner shares the page.
Only the latest snapshot is kept, as a list of the pieces' stored objects.
An object is deleted only when neither the current pieces nor the snapshot use it.

### Live page or snapshot

A page is **live** while its Agent is enabled.
The owner and the people on its viewer list then get the page with its bridge, and a sleeping Agent wakes when the page asks it something.
Everyone else with a public link gets the snapshot.
While the Agent is disabled or deleted, everyone gets the snapshot, the owner's preview in the app included.

In a snapshot the page reads the snapshot's pieces, and every request, prompt and conversation call is refused at once.
The share page says that it is a snapshot and when it was taken, outside the page, where the page cannot hide it.
The content host serves each piece of a public snapshot at its own address, named by a hash of the stored object.
Such a piece is sandboxed like raw bytes and cacheable for good, because the object behind an address never changes.

### The publish check

Each version of an interactive page is read before it is stored.
It is refused when its snapshot would break for sure, for example when it reads page data nobody published.
It is also refused when it reaches the bridge in a way the check cannot follow, or a script cannot be read.
A page that loads from the Agent when it opens and reads no page data at all is refused too.
The refusal names each line and the fix, and the previous version stays.
Calls to the Agent while the page loads only get a warning, because they work live and stay empty in the snapshot.
A page that holds a conversation gets one warning too.
Its chat works only for the owner, in the app, on a sealed page, so the page must show something where chat is refused.
A conversation never counts as loading from the Agent when the page opens, since its snapshot rightly shows that chat is not available.

When the owner makes a page public, their own browser opens the snapshot and tries its controls.
The Share dialog then shows what stays empty, before the link is shared.
A refused chat is not listed there, because a snapshot never chats.

### On a Sealed Page

A [Sealed Page](sealed-pages.md) blocks the page's own requests to other sites.
So a sealed interactive page gets its data only through the bridge: from its page data and from its Agent's server.
The publish check warns about a script from a host other than the allowed library hosts, because a Sealed Page blocks it.
It is a warning, not a refusal, and it shows whether or not the owner seals artifacts.
What this leaves open, such as outside addresses inside page data, is listed under [sealed-pages](sealed-pages.md#known-limits).

### A page's model

The owner picks what a page's Sessions run on with **Set model** in the artifact's menu, from the chat's own picker.
A page with no pick follows the Agent's channel pair ([harness-config](harness-config.md)).
A profile that cannot run on the Agent refuses the prompt before the Agent wakes, and a profile a page names cannot be deleted ([profiles](profiles.md)).

### Viewers of a live page

A viewer of a live page acts under the owner's grant, as in a shared Slack channel.
That is a signed-in person on the viewer list of a restricted or a public page.
Each call needs the share page's relay token, bound to the viewer, the artifact and its version.
So artifact code cannot borrow the viewer's session.
Each call checks the viewer and the artifact again, so a removed viewer is stopped at the next call.

A viewer's prompt starts or continues the viewer's own Session on the Agent, titled with their email, so the owner sees who asked what.
An Agent at a spend limit is not woken, and the viewer is told why ([spend-limits](spend-limits.md#unattended-work)).
Every call is in the security log under the viewer, never with its content ([logging](logging.md)).

## Guarantees

- A page reaches only the Agent that published it, and every call runs under the owner's grant.
- A relayed call from a shared page is refused without the share page's relay token, whatever its cookie.
- A public link never gives a visitor a way to the Agent: only signed-in owners and listed viewers get the live page.
- A page whose Agent is disabled or deleted is served as its snapshot to everyone.
- A stored object that the snapshot uses is never deleted while it does.
- The platform takes every snapshot; an Agent never does.

## Related

- [artifact-library](artifact-library.md): artifacts, versions, sharing and the share host.
- [agent-lifecycle](agent-lifecycle.md#wake): how a request wakes the Agent.
- [channel-turns](channel-turns.md): how an unattended page Session is gated.
- [profiles](profiles.md): the profile a page's model names.
- [sealed-pages](sealed-pages.md): what a sealed interactive page may load.
- [page-conversations](page-conversations.md): the owner's chat with the Agent inside a sealed page.
