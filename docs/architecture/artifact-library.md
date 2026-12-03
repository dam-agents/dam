# Artifact library

Last verified: 2026-12-03

The **Artifact Library** is where agents and users publish work products, such as HTML pages, React components, Markdown, code and files, and share them with people outside the platform.
An **Artifact** belongs to its owner, names the Agent that published it, and outlives both the sandbox and the Agent.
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
An Agent's own artifact tools see only the artifacts that Agent published, so a person who talks to a shared Agent cannot reach the owner's other work through it.
The owner sees the whole library on the **Artifacts** page, and an Agent's chat lists that Agent's artifacts alone.
In a Shared Agent's chat, an [Agent Editor](agent-editors.md) lists and opens the artifacts that Agent published, read from the owner's library.
Their reads reach only that Agent's artifacts, never the owner's uploads or the work of the owner's other Agents.

Every publish appends a version, and the owner reads the whole history in the app, or edits a text artifact's current version.
A version records who wrote it and, when known, the Session that produced it, which the Home feed shows.
Of two concurrent publishes, one wins and the other is refused.
An owner's edit in the app names the version it changed and is refused when a newer one exists, so it never silently replaces an Agent's revision.

An artifact's kind is fixed at creation, and no revision can change it.
So a link vetted while it served plain text can never start serving executing HTML.

From any surface that shows an artifact, the user can **continue** it: a new session opens on the publishing Agent with the artifact's reference in the composer and nothing sent.

### Interactive pages

An HTML artifact can be declared interactive at creation, and it can be private or restricted, never public.
The renderer injects a platform-owned bridge into the page without changing the stored HTML.
The page holds no credential: the host app checks the sending frame and makes every call with the owner's identity.

- **A prompt.** A button can send a prompt into the open chat with the publishing Agent, through the normal chat path.
  Outside that chat, the page can ask for a Session of its own, one per owner and artifact, or one per named conversation.
- **A request.** A page can share state with its Agent through the **Artifact API**, an HTTP server that the Agent runs on loopback in its own sandbox.
  The `api-server` reads the Agent from the artifact, never from the caller, so a page reaches only the Agent that published it.
  The Agent starts and keeps its server alive; the platform never supervises it.
  Every request names who is calling, owner or viewer, in headers the page cannot set.
  That identity tells the server whose data to serve and grants nothing, because every call runs under the owner's grant.

A Session that a page's prompt opens runs unattended, as a channel turn: nobody answers its permission prompts.
The owner gets a notice when their own page prompt opens such a Session, and the security log records every prompt without its text.
Past versions cannot send prompts or requests.

### A page's model

The owner picks what a page's Sessions run on with **Set model** in the artifact's menu, from the chat's own picker.
A page with no pick follows the Agent's channel pair ([harness-config](harness-config.md)).
A profile that cannot run on the Agent refuses the prompt before the Agent wakes, and a profile a page names cannot be deleted ([profiles](profiles.md)).

### Viewers of a shared page

A viewer of a restricted interactive page acts under the owner's grant, as a person in a shared Slack channel does.
Each call needs the share page's relay token, bound to the viewer, the artifact and its version, so artifact code cannot borrow the viewer's session.
Each call checks the viewer and the artifact again, so a viewer the owner removes is stopped at the next call.

A viewer's prompt starts or continues the viewer's own Session on the Agent, titled with their email, so the owner sees who asked what.
An Agent at a spend limit is not woken, and the viewer is told why ([spend-limits](spend-limits.md#unattended-work)).
Every call is in the security log under the viewer, never with its content ([logging](logging.md)).

### Sharing model

**Visibility** is one field with three values.
The two that have a link share one URL on the share host, keyed by an unguessable slug, so switching between them never changes the link.

- **Private** is the default: in the app only, with no link.
  A channel message cannot carry a private artifact's in-app link, because the platform swaps that link for the share URL ([slack-guarantees](slack.md#guarantees)).
  The one exception is the owner's direct message with the publishing Agent in Slack, where the link opens behind the owner's sign-in.
- **Restricted** opens the link to the owner and to the emails on a **Viewer Allowlist**.
  A visitor signs in on the share host, and the artifact renders when the verified email matches a listed one.
  Anyone else sees a no-access page that shows neither the title nor the owner.
- **Public** opens the link to anyone, and the slug is the whole access control.

A restricted artifact stays restricted until the owner changes it in the Share dialog.
An agent or the CLI can add and remove its viewers, but cannot make it private or public.
Nor can they clear the viewer list a private artifact keeps, or make that artifact public.
So no sequence of calls from those surfaces turns an owner's restriction into a public link.
An artifact an agent creates is private unless the agent asks for public, and the tools change sharing only when the user asks.
Only the owner widens the audience of an interactive page.

A share link serves only the current version, so removing something in a revision removes it from everyone holding the link.
An optional retention date schedules the artifact's permanent deletion, whatever its visibility.
A folder's public page lists only its public artifacts.
A sharing change is one transaction, so visibility, retention and the allowlist always change together.

### The share host — trust boundary

User content is never served from the app origin.
The **share host** serves only by-link surfaces: share pages, share sign-in, folder pages and a few other by-link endpoints, never an app route.
The **content host** serves only the framed artifact and its raw bytes, with no cookie and no sign-in.
The app origin shares no cookie and no token with either host, so a malicious artifact cannot reach the app's tokens or its API.

A restricted artifact needs a viewer identity that is not the app's.
The share host signs a visitor in through its own identity-provider client, whose tokens are useless against the `api-server`, and the browser holds only an opaque cookie.

A share page is two documents from two origins: the platform's page on the share host, and the artifact in a frame from the content host.
Artifact code runs as the content origin, so it can neither read the share session nor call the share host as the viewer.
A restricted frame carries a short-lived render token for exactly one artifact and version.
Rendering is client-side, and raw bytes are served inline only for images, so no user document runs outside the frame.

### Publishing and download paths

- **Agents** publish with the artifact tools.
  Large content goes straight to the object store through the agent's gateway, by a short-lived link, and downloads work the same way.
- **Users** upload from the Artifacts page, through an authenticated route on the app origin.
- **Workspace files** promote into artifacts from the chat's file panel, attributed to the sandbox's Agent and labelled with the file's path.

### Lifecycle

Deleting an artifact removes its row and all its versions together, then deletes the bytes.
A periodic sweep permanently removes artifacts whose retention date passed a grace window ago.
Deleting an Agent never touches its artifacts.

Every change raises a domain event, for live updates in open browsers.
Publishing, sharing, viewing and deleting are also recorded as [Activity Events](usage-tracking.md), only when a person caused them.
Sharing counts only when an artifact leaves private.

## Guarantees

- An Agent's artifact tools reach only the artifacts that Agent published.
- An Agent Editor reads only the artifacts the Shared Agent published.
- An artifact's kind never changes after creation.
- A share link only ever serves the current version.
- Only the owner, in the Share dialog, lifts a restriction or widens an interactive page's audience.
- A page reaches only the Agent that published it, and every call runs under the owner's grant.
- User content never runs on the app origin, and the by-link hosts share no cookie or token with it.
- A relayed call from a shared page is refused without the share page's relay token, whatever its cookie.
- A version is never misattributed: when the Session is unknown, it stays unattributed.

## Related

- [environments](environments.md): the share host also fronts Environments.
- [agent-lifecycle](agent-lifecycle.md#wake): how a request wakes the Agent.
- [channel-turns](channel-turns.md): how an unattended page Session is gated.
- [security-and-credentials](security-and-credentials.md): identity and the share sign-in client.
