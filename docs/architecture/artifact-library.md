# Artifact library

Last verified: 2026-12-30

The **Artifact Library** is where agents and users publish work products, such as HTML pages, React components, Markdown, code and files, and share them with people outside the platform.
An **Artifact** belongs to its owner, names the Agent that published it, and outlives the sandbox and, unless the Agent is restricted, the Agent.
Publishing again adds a version and keeps the share link.
Owners organize artifacts into **Folders**.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/artifact-library-hosts.dark.svg">
  <img src="../diagrams/artifact-library-hosts.light.svg" alt="Agents and owners reach the artifact library in the api-server, which keeps rows in Postgres and bytes in the object store; a visitor with a link opens the share host, which frames the artifact from the content host, and neither shares a cookie with the app">
</picture>

## How it works

Bytes live in the object store ([persistence](persistence.md)) and metadata in Postgres; links are served from a **share host** and a **content host**.

### Artifacts and versions

An artifact is attributed to the Agent that published it, or to the sandbox's Agent when a person promotes a workspace file, or to the user for an upload.
An Agent's own key changes only the artifacts that Agent published, and reads only those, its sub-agents' and those [shared with it](shared-artifacts.md).
So a person who talks to a shared Agent cannot reach the owner's other work.
Folders are the owner's: an Agent's key is refused them, and files an artifact only by a folder id it is given.
The owner sees the whole library on the **Artifacts** page, and an Agent's chat lists that Agent's artifacts alone.
An [Agent Editor](agent-editors.md) finds a Shared Agent's artifacts on their own Artifacts page and works with them as its owner does.
The owner's folders stay hidden from them.

Every publish appends a version; the owner reads the whole history in the app, or edits a text artifact's current version.
A version records who wrote it and, when known, the Session that produced it.
The CLI sends the calling Session's id with a publish, and the version records it only when the artifact's Agent holds that Session in its [Session directory](metrics.md).
The id never authorizes the publish.
Of two concurrent publishes, one is refused.
An owner's edit in the app names the version it changed and is refused when a newer one exists, so it never silently replaces an Agent's revision.

An artifact's kind is fixed at creation, and no revision can change it, so a link vetted as plain text never starts serving HTML.

The user can **continue** an artifact: a new session opens on the publishing Agent with the artifact's reference in the composer and nothing sent.

### Interactive pages

An HTML artifact can be declared interactive at creation.
Such a page reads content the platform keeps for it, sends its Agent prompts and shares live state with the Agent's server.
A public link of such a page serves its snapshot, never the live page ([interactive-pages](interactive-pages.md)).

### Sharing model

**Visibility** is one field with three values.
The two that have a link share one URL on the share host, keyed by an unguessable slug, so switching between them never changes the link.

- **Private** is the default: in the app only, with no link.
  A channel message cannot carry a private artifact's in-app link, because the platform swaps that link for the share URL ([slack-guarantees](slack.md#guarantees)).
  The one exception is the owner's direct message with the publishing Agent in Slack, where the link opens behind the owner's sign-in.
- **Restricted** opens the link to the owner and to the verified emails on a **Viewer Allowlist**, each a `viewer` of it ([access](access.md)).
  On an interactive page, a viewer uses the live page as the owner does, and makes the Agent act.
  The page's chat is the exception: it is the owner's alone ([page-conversations](page-conversations.md)).
  A visitor signs in on the share host, and the artifact renders when the verified email matches a listed one.
  Anyone else sees a no-access page that shows neither the title nor the owner.
  Its list can also name [Agents](shared-artifacts.md).
- **Public** opens the link to anyone, and the slug is the whole access control.
  An interactive page's public link serves its snapshot ([interactive-pages](interactive-pages.md#live-page-or-snapshot)).

A restricted artifact stays restricted until the owner, or an editor of its Agent, changes it in the Share dialog.
A person signed in to the CLI can add and remove its viewers, but cannot make it private or public.
An API key, an Agent's own included, sets no viewer list and leaves a restricted artifact alone: it only makes an artifact private or public.
No key makes an artifact of a [Restricted Agent](restricted-agents.md#what-only-a-person-publishes) public.
Nor can they clear the viewer list a private artifact keeps, or make that artifact public.
So no sequence of calls from those surfaces turns an owner's restriction into a public link.
An artifact an agent creates is private unless the agent asks for public, and the agent changes sharing only when the user asks.
The same holds for widening an interactive page's audience.

A share link serves only the current version, so removing something in a revision removes it from everyone holding the link.
An optional retention date schedules the artifact's permanent deletion, whatever its visibility.
A folder's public page lists only its public artifacts.
A sharing change is one transaction, so visibility, retention and the allowlist always change together.

### The share host — trust boundary

User content is never served from the app origin.
The **share host** serves only by-link surfaces: share pages, share sign-in, folder pages and a few other by-link endpoints, never an app route.
The **content host** serves artifact documents and raw bytes, and the [browser panel's stream viewer](browser-panel.md#viewer-boundary) under a separate path.
It holds no app sign-in cookie or sign-in token.
Artifact render tokens and browser stream tickets are limited to their own surfaces; the stream viewer writes neither cookies nor shared browser storage.
The app origin shares no sign-in credential with either host, so a malicious artifact cannot obtain the app's sign-in through their storage.
The app and standalone stream viewer use strict opener isolation; artifact documents do not inherit that policy.
This difference severs a popup reference from an artifact to the viewer, including a viewer opened directly on the same content origin.
Agent-authored previews inside the app remain opaque-origin frames.

A restricted artifact needs a viewer identity that is not the app's.
The share host signs a visitor in through its own identity-provider client, whose tokens are useless against the `api-server`; the browser holds only an opaque cookie.

A share page is two documents from two origins: the platform's page on the share host, and the artifact in a frame from the content host.
Artifact code runs as the content origin, so it can neither read the share session nor call the share host as the viewer.
A restricted frame carries a short-lived render token for exactly one artifact and version.
The live frame of a public interactive page carries one too; without it, the content host serves the page's snapshot.
Rendering is client-side, and raw bytes are served inline only for images, so no user document runs outside the frame.

An artifact runs in the browser of whoever opens it.
A **Sealed Page** is an artifact shown under a policy that keeps it from reaching other sites from there ([sealed-pages](sealed-pages.md)).

### Publishing and download paths

- **Agents** publish with `dam artifact` ([cli](cli.md)).
  Large or binary content goes straight to the object store through the agent's gateway, by a short-lived link, and downloads work the same way.
- **Users** upload from the Artifacts page, through an authenticated route on the app origin.
  Their downloads come straight from the object store when browsers can reach it.
- What the api-server carries itself it streams, within one rate and one number of transfers per replica that Agent file transfers share, so a large file never slows sessions.
- **Workspace files** promote into artifacts from the chat's file panel, attributed to the sandbox's Agent and labelled with the file's path.

### Lifecycle

Deleting an artifact removes its row, all its versions, its page data and its snapshot together, then deletes the bytes.
A periodic sweep removes artifacts whose retention date passed a grace window ago.
Deleting an Agent keeps its artifacts, but a Restricted Agent's go with it ([restricted-agent-content](restricted-agent-content.md#artifacts)).

Every change raises a domain event, for live updates in open browsers.
Publishing, sharing, viewing and deleting are also recorded as [Activity Events](usage-tracking.md), only when a person caused them.
Sharing counts only when an artifact leaves private.

## Guarantees

- An Agent's key changes the artifacts that Agent published, reads its sub-agents', and gets from another only what its share list gives.
- An artifact's kind never changes after creation.
- A share link only ever serves the current version, or an interactive page's latest snapshot.
- Only the owner or an editor of its Agent, in the Share dialog, lifts a restriction or widens an interactive page's audience.
- User content never runs on the app origin, and the by-link hosts share no cookie or token with it.
- A vendor file an artifact page loads from cdnjs states the hash of that file.
- A version is never misattributed: when the Session is unknown, or not one of the artifact's Agent's own, it stays unattributed.

## Related

- [shared-artifacts](shared-artifacts.md): artifacts shared with Agents.
- [Apps](apps.md): the share host also fronts Apps.
- [interactive-pages](interactive-pages.md): pages that talk to their Agent, page data and snapshots.
- [sealed-pages](sealed-pages.md): what a Sealed Page may load, and why the policy comes from outside the page.
- [security-and-credentials](security-and-credentials.md): identity and the share sign-in client.
