# Artifact library

Last verified: 2026-11-30

## Overview

The **Artifact Library** is where agents and users publish work products — HTML pages, React/JSX components, markdown, code, plain text, and binary files — organize them into **Folders**, and share them with people outside the platform.
An **Artifact** is owner-scoped like every other resource, is attributed to the Agent it came from — the Agent that published it, or the sandbox's Agent when a person promotes a workspace file (or to the user, for manual uploads) — and outlives both the sandbox and the agent that produced it.
An Agent's own artifact tools see only the artifacts that Agent published, as its environment tools see only its own [Environments](environments.md); the owner sees the whole library in the app ([agents](#publishing-and-download-paths)).
Publishing a new revision keeps the same identity and share link and appends to a per-artifact **version history** the owner can flip through in the app; the share link itself only ever serves the current version ([sharing model](#sharing-model)).
The history holds every version including the current one — creation writes the first row, each revision writes its own — and a version records the session that produced it when one is known, which is how the Home feed shows an artifact on the card of the session that made it.
The session becomes known after the fact: the platform's artifact tools mark their results, the agent-runtime spots the marker in the session's ACP stream — frames it already proxies, each carrying its session id — and reports the touch over its runtime channel.
The write is scoped to the calling agent's own artifacts and never overwrites another session's attribution, so a failure anywhere leaves a version unattributed rather than misattributed.
Terminal sessions bypass ACP and stay unattributed.

A version also records **who wrote it** — the owner, when a person edited it in the app, or the publishing agent.
Every writer states this, and the writes the platform makes for its own bookkeeping name the agent they were made for, so a single artifact's history never mixes a named author with a blank one.
Only versions from before the platform tracked authorship name nobody, rather than attributing a write to whoever happens to own the library.

Agent attribution is also what lets a person **continue** an artifact.
From any surface that shows one, the user starts a new session on the Agent that published it, with the artifact's internal reference — the name the artifact tools take — already in the composer and nothing sent.
The user reads that line, edits it, and decides whether to send, so no revision starts without a prompt the user wrote.
An upload has no publishing Agent, so it offers no continuation.

Concurrent revision publishes are detected — one wins, the other is refused with a conflict and leaves no partial version behind.
An **interactive edit** is guarded further: it states the version it changed and is refused when the head has already moved on, so an owner editing in the app never silently replaces a newer agent revision.
The owner is told instead, and may then overwrite deliberately.
An agent's publish always appends and is never refused on these grounds — only a surface that can hold stale text on a screen claims a version.

An artifact's **kind is settled when it is created** and no revision can move it — neither by declaring one nor by renaming into another extension.
The share link outlives every revision, so a mutable kind would let a URL vetted while it served inert text later serve executing HTML or JSX to the same audience; publishing executable content is fine, silently changing what an already-shared link *does* is not.
It also keeps a version history coherent, since every version renders through the artifact's one kind.
Title and file name stay editable, and both describe the whole artifact rather than one revision: the history snapshots bytes, so a past version downloads under the artifact's current name.

An artifact also carries an **icon**, one emoji, so the user tells it apart from the others in the library and in its browser tab.
The Agent picks it when it publishes, as it picks the title, without being asked: the publish tool tells it to pick one that sets this artifact apart from the others it published, and the update tool gives one to an artifact that has none.
The icon is optional, so an Agent on an older skill still publishes, with no icon.
The platform stores exactly one emoji and refuses anything else, so a stored icon always draws.
Emoji only, rather than also an icon set: an emoji brings its own colours, which light and dark tab strips both show, and needs no dependency.
Like the title, it describes the whole artifact, a new version keeps it, and the owner changes or clears it in the Rename dialog.
The list row and the docked preview's top bar show it before the title.
The share page and the app's own artifact page use it as the tab favicon, an SVG drawn in the page from the emoji alone; the framed document carries it too, for when its address is opened by itself.
An HTML artifact that names its own favicon keeps it.
An artifact without an icon, such as an upload or one published before icons, shows on its share page what the [share host](#the-share-host--trust-boundary) gives any share page, its Agent's avatar or the brand icon, and in the app the brand icon.

The design is a port of a proven external tool (the "slop" artifact vault) onto platform rails: content bytes live in the S3-compatible object store ([persistence](persistence.md)), metadata lives in Postgres, the agent-facing surface is the per-agent platform MCP server, and by-link serving happens on two dedicated hosts — a **share host** for the pages and a **content host** for the framed artifact itself.

## Interactive pages

An HTML artifact can be declared **interactive** at creation; it can be private or restricted, never public.
For every user, a button in its latest version can send a prompt into an existing open chat with its publishing Agent.
The app checks the sending frame and the preview's agent before submitting through the normal chat path.
If the Agent is unavailable, the conversation is missing or loading, the Session is a terminal, or the user has switched conversations, the app refuses the prompt and shows a notification explaining how to try again.
Accepted prompts use the normal chat reporting for replies, queued turns and delivery errors; the page receives no separate answer.
Publishing an updated artifact uses the normal version flow.

The same page can also **share state with its Agent** through the **Artifact API**, an HTTP server the publishing Agent runs inside its own sandbox on the fixed Artifact API Port, bound to loopback.
The state lives with the Agent, so both the page and the Agent read and change it, unlike the page's own browser storage, which the Agent never sees.
Unlike a prompt, this is request and response.
One request travels four hops: the page posts it to the host app; the app checks the frame and the same gate as for prompts, then calls the api-server with the owner's own session; the api-server checks the artifact and wakes its Agent through the reachability primitive ([agent-lifecycle](agent-lifecycle.md#wake)); agent-runtime relays it over loopback to the Agent's server, and the answer comes back the same way.
The call names an artifact, never an Agent: the api-server reads the publishing Agent from the artifact, so a page can only reach the Agent that published it, and uploaded artifacts (no publishing Agent) get no access.
It serves only artifacts that are owned by the caller, HTML, interactive and not public.
Any HTTP status the server returns is a normal answer; a typed failure reason reports only what the platform could not deliver, such as nothing listening on the port, a timeout, a body over the size cap or too many requests in flight from one frame.
The bridge also rejects any request the host has not answered within three minutes, longer than a wake plus the relay timeout, so every call settles even when the host drops it.
Bodies are text only and capped both ways, and only the content type crosses in either direction, plus the caller headers below.
The Agent starts and keeps its server alive itself; the platform never starts, supervises or restarts it, so after hibernation the page reports nothing listening until the Agent starts it again.
Every relayed request names **who is calling**, in headers agent-runtime sets on the loopback request and the page cannot: `x-platform-caller-role` (`owner` or `viewer`), `x-platform-caller-sub` (the person's identity provider subject, which the share host's own client shares with the app because both sit in one realm) and, when the identity provider verified it and it is plain ASCII (a header value), `x-platform-caller-email`, trimmed and lowercased.
The owner's own calls are `owner`; on a share page the owner, recognised by sub as the share host lets them in, is `owner` and everyone else `viewer`.
The identity tells the Agent's server who to serve, so it can keep each person's data apart; it grants nothing, since every call still runs under the owner's grant.
The page gets the same values from the bridge's `whoami`, answered by the host without reaching the Agent: for display only, never proof to send back.
An Agent Editor gets no role of its own, because the in-app bridge reaches only the caller's own artifacts.
The contract is in [`packages/api-server-api/`](../../packages/api-server-api/) and [`packages/agent-runtime-api/`](../../packages/agent-runtime-api/).

The renderer injects a platform-owned bridge (`sendPrompt`, `request` and `whoami`) without changing the stored HTML.
It sends requests to the host over `window.postMessage`; the in-app sandbox retains an opaque origin and receives no app credentials.
The host validates both the message payload and the sending window against its preview frame: the injected API is an authoring convenience, not an authorization gate.
The page still never holds a credential for either call.
The frame is sandboxed without modals, so browser dialogs are blocked.
A link the page opens in a new tab escapes the sandbox, so a link to a shared page loads as if the viewer pasted it.

Callbacks are available in the docked preview inside the publishing Agent's chat, including maximized, and work in a newly started conversation without reloading the page.
There is no permanent Session binding: the currently open conversation is the destination.
The same preview on a page outside that chat sends no requests, and refuses a plain prompt with a notice that the button works in the Agent's chat.
A prompt there that asks for a session of its own (`sendPrompt(text, { newSession: true })`) starts or continues the owner's own Session for that page on the publishing Agent, one per owner and artifact, as a viewer's prompt does below.
The server checks the artifact again, as for a request; it hands the prompt to the same delivery as a viewer's, so the Agent is woken, not at a spend limit, and the turn runs unattended as a channel turn, on the page's [model](#a-pages-model).
The Session is titled with the artifact's title alone, and the owner gets a notice that names the Agent, says nobody answers the turn's permission prompts, and opens the Session once the Agent has named it; every such prompt is in the security log under the owner, without its text.
In the publishing Agent's chat the open chat stays the destination, with or without the option.

A page used for many separate conversations, such as one per thread, names the conversation with each prompt: `sendPrompt(text, { conversation: "<key>" })`.
The key is 1 to 64 letters, digits, dots, underscores or hyphens; the bridge throws on any other, and the server refuses it.
Each conversation of one caller on one page gets a Session of its own, keyed by the page, the caller and the conversation, and a later prompt with the same key continues it; a prompt without a key keeps the caller's one Session for the page.
The key only splits the caller's own Sessions for that page, so it never reaches another person's Session or a chat.
A prompt with a key always wants a Session of its own: for the owner it goes to their Session for that conversation even in the publishing Agent's chat, and where no such Session can start it is refused with a notice.
The Session's title ends with the key, and the security log records the key, never the prompt text.
Historical versions cannot send prompts or requests.
An interactive page can never become public: the sharing write refuses it, and the Share dialog offers only private and restricted.
The owner can share it with named viewers like any other artifact, and only from the Share dialog.
The dialog warns the owner there that viewers can read and change the Agent's data and send it prompts, under the owner's Agent, and that the Agent sees their email.
The agent tools and the CLI never widen that audience: they refuse to make the page restricted or to add a viewer to it, and only narrow it, by removing viewers.

### A page's model

The owner picks what the Sessions a page's prompts open run on with **Set model** in the artifact's menu, offered for an interactive HTML page an Agent published.
The pick is the chat's own picker, in the two slots a Slack channel keeps, a profile or values of their own, saved as it is made; **Use agent default** clears it, and a page with no pick follows the Agent's channel [pair](harness-config.md).
It reaches only a Session that a prompt opens, the owner's own for the page and each viewer's: a Session that already runs keeps the values it started on, as a Slack thread does, and a prompt sent into the open chat runs on that chat.
A profile that cannot run on the Agent refuses the prompt before the Agent wakes, and the person is told so, rather than running on a model the owner did not pick.
A page that names a profile is among its uses, so the profile cannot be deleted while it does ([profiles](profiles.md)).
Detaching a provider from the Agent names the pages whose pick runs on it, since their prompts stop with it.

### Viewers of a shared page

A viewer uses a shared interactive page as its owner does: they act under the owner's grant, as a person in a shared Slack channel does.
On the share host the content host injects the owner's bridge, and the share page relays the frame's messages to two share-host routes, one for requests and one for prompts.
The relayed frame is sandboxed without same-origin, so its document has an opaque origin of its own: no other artifact's code on the content origin can script it, even when it opens the share page in a popup.
The share page accepts a message only from that frame's window.
The routes accept a call only with the share page's **relay token**, so artifact code cannot use the viewer's share session behind the share page's back.
The content host is on the same site as the share host, so the browser sends the share session cookie with a call any artifact forges; the cookie alone never authorizes a relayed call.
Rendering the share page mints the token, bound to the viewer, their share sign-in, the artifact and its current version, and writes it into the page's own relay script, which sends it as a bearer credential; the frame never sees it.
A call without the token, or with one minted for another viewer, sign-in, artifact or version, is refused and logged, whatever its cookie and origin.
The token lives as long as a share sign-in, so a page left open keeps working; a reload mints a fresh one, and signing out or a new version makes the old one useless.
The routes also accept a call only from the share origin, as a second layer.
A page that relies on its own browser storage loses it there, as in the in-app preview.
Each call is checked again from the start: the viewer's share session and the viewer list, then that the artifact is still restricted, interactive and published by an Agent.
A page the owner makes private or plain and a viewer the owner removes both stop the next call.

- **A request** wakes the Agent and goes to its Artifact API server, with the same limits and failure reasons as the owner's, naming the viewer in the caller headers.
- **A prompt** starts or continues the viewer's own Session on the Agent, one per viewer and artifact, titled with the viewer's email and the artifact's title, so the owner sees who asked for what.
  A prompt that names a conversation goes to the viewer's own Session for that conversation instead, titled with the key as well, as the owner's does.
  It is typed `artifact`, as the owner's Session for the page is, so the session list files it with the channels and the Home feed can filter it on its own.
  The prompt names the viewer and the page, and tells the Agent the viewer sees only the page, not its reply.
  The viewer gets an answer once the Agent is awake, without waiting for the turn, and the page shows a short notice.
  The turn runs on the page's [model](#a-pages-model) and counts as a channel turn: nobody answers its permission prompts, so they are refused, and its credentialed requests are gated as a channel turn's are ([channel turns](channel-turns.md)).
  An Agent at a spend limit or the Spend Ceiling is not woken, and the viewer is told why ([spend limits](spend-limits.md#unattended-work)).

Every call, allowed or refused, is in the security log under the viewer, with the artifact and the owner, and never with the prompt or the request ([logging](logging.md)).
A public interactive page, which the sharing rules forbid, would get a refusing bridge instead: its calls fail at once and post nothing.
Out of scope: limits per viewer on what the Agent may do.

## Sharing model

**Visibility** is one field with three values, and the share link — a URL on the share host keyed by an unguessable random **slug** — is the same for the two that have one, so switching between them never changes the link.

- An artifact is **private** by default: visible in-app only, no link.
  A channel message that carries its in-app `platform://artifacts/<id>` link is refused, so the link never reaches Slack or Telegram as dead text or as a page nobody shared: the platform replaces the link with the artifact's share URL, and a private artifact has none ([slack guarantees](slack-guarantees.md#3-who-decides-what)).
  The one exception is the 1:1 Slack DM between an Agent and its owner: there the link becomes the artifact's own address in the app, which opens behind the owner's sign-in, and only for an artifact that Agent published.
- **Restricted** opens the link to a named group.
  The owner keeps a **viewer allowlist** of email addresses — emails, not user ids, because a listed person may exist only in the identity provider and never have signed in to the platform.
  Viewers need an account admitted by that identity provider; an email address alone does not create one.
  An empty list leaves the link accessible only to the owner.
  A visitor signs in with that provider; the artifact renders when the verified email from that sign-in matches a listed one (normalised once, at the boundary: trimmed and lowercased), or when the visitor is the owner.
  Anyone else lands on a plain no-access page naming the email they signed in with and offering to switch account; it shows neither the title nor the owner.
  Here the slug only *locates* the artifact — the share session authorizes.
  The Share dialog, the agent tools and the CLI all set it through the same sharing write, with the same normalisation and cap.
  A change either replaces the whole list or adds and removes single emails and keeps the rest, resolved against the locked row, so an agent or the CLI can change one viewer without knowing the others.
  An agent sees the list on every artifact its tools hand back, so it can say who has access.
  A restricted artifact stays restricted off the Share dialog: an agent or the CLI adds and removes its viewers, and only the owner, in the Share dialog, makes it private or public.
  A private artifact that keeps its viewer list is the owner's restriction too: an agent or the CLI can restrict it again but cannot clear the list or make it public.
  No sequence of calls from those surfaces therefore turns an owner's restriction into a public link.
  Only the owner widens the audience of an [interactive page](#interactive-pages).
  A caller that is not the app, an agent or the CLI keeps to private and public, cannot change a restricted artifact, and cannot make public one that keeps its viewer list.
  That includes a Platform API key, so `dam artifact share` changes viewers only with a `dam login` sign-in or a CLI-issued token in `DAM_TOKEN`.
  An artifact an agent creates is private unless the agent passes public.
  The agent tools tell it to change sharing only when the user asks — a public link when the user asks for one, viewers only for the people the user names — and to recommend the narrowest level that fits.
- **Public** opens the link to anyone.
  For a public artifact the slug is the *entire* access control: there is no account, token, or password on the public side — whoever holds the link may view, and guarding the link is the sharer's responsibility (deliberately: a second factor sent alongside a leaked link leaks with it).
- An optional **retention** date bounds the *artifact's* lifetime — it schedules permanent deletion, not link expiry, and applies regardless of visibility (a private artifact is deleted the same way; storage lifecycle is a separate concern from sharing).
  On the public side, a past-due link answers "gone" (with a distinct "scheduled for deletion" page during a grace window in which the owner can still restore it by choosing a new date); once the grace window passes, a background sweep hard-deletes the content.
- A folder has a public page of its own, listing only the *public* artifacts inside it — restricted ones never appear there, since the page itself has no viewer; a folder with nothing public is indistinguishable from a nonexistent one.
- A share link serves **only the current version** — the page, the framed content and the source download alike, for public and restricted links.
  The page offers no version navigation and frames the current version whatever a visitor asks for; a frame or byte address naming any other version answers "not found".
  A share link is a publishing surface, not a revision log: an owner who removes something in a revision has removed it from everyone holding the link.
  The history stays with the owner, in the app.
- Each successful share-page render increments a per-artifact **view count**, surfaced in-app as a cheap reach signal.

A sharing change — visibility, retention date, and the viewer allowlist — is one transaction: the artifact row is locked, every part of the new sharing state lands together or not at all, and the share event is judged against the state the change replaced, so no failure can leave a restricted link with a stale allowlist or fire a share for a transition that never committed.

## The share host — trust boundary

User-generated content is never served from the app origin.
Two dedicated by-link hosts (separate subdomains, both mandatory, wired through the cluster ingress and configured via Helm) carry it:

- The **share host** serves *only* the by-link surfaces — share pages and their source download, folder pages, the share sign-in routes, the relay routes for [viewers of a shared interactive page](#viewers-of-a-shared-page), the read-only knowledge-base MCP endpoint, the front door of [Environments](environments.md#addresses) (`/e/<address>`) and the brand icon the share pages show in the browser tab (`/brand/`) — never an app route.
  The icon is the operator's SVG, so it is served sandboxed: it cannot run script as the share origin.
  An artifact cannot set the tab icon itself, because the browser takes it only from the top-level share page, never from the frame.
  A share page of an artifact with its own [icon](#overview) shows that emoji in the tab; one without shows its Agent's [avatar](agent-avatars.md) instead, inlined in the page so it reaches only viewers the page lets in; an uploaded artifact without an icon, an artifact whose Agent is gone and a folder page keep the brand icon.
  A public link therefore shows its Agent's avatar, never its name.
- The **content host** serves *only* the framed artifact document and its raw bytes.
  It has no cookie, no sign-in, and no page of its own, so there is nothing on that origin for artifact code to act as.
  The one frame whose bridge reaches an Agent — a restricted interactive page on its share page — does not run on that origin at all: its sandbox gives it an opaque origin, so artifact code on the content origin cannot script it.

The api-server host-gates every request before any app route or auth middleware: requests for the share host go to a self-contained share-host app — the artifact viewer, share sign-in, the read-only [knowledge-base MCP endpoint](knowledge-bases.md#sharing) under `/mcp/kb` and the [Environments](environments.md#addresses) front door under `/e` — requests for the content host go to the content app, and everything else falls through to the platform surface.
The app origin shares nothing with either by-link origin — no cookie, no token — so a malicious artifact cannot reach Keycloak tokens, the tRPC surface, or app cookies, because none of them exist on its origin.
An install inside an Environment can have a second share and content host, each pair with its own apps, sign-in and session ([environments](environments.md#an-install-inside-an-environment)).

**Share session.** A restricted artifact needs a viewer identity on the share host, and that identity is deliberately not the app's.
The share host signs the visitor in through a dedicated public Keycloak client (authorization code with PKCE, asking for OpenID identity and email, see [identity](security-and-credentials.md#identity)).
Its redirect is pinned to the share host's callback (on an install with a backchannel, each share host's own) and its tokens carry no api audience, so a token minted for it is useless against the api-server.
The code is redeemed server-side and no token ever reaches the browser: the browser holds an opaque session id in an `HttpOnly` cookie scoped to the share origin, pointing at a Redis-held session that carries the subject, the email and whether the provider verified it, and a fixed lifetime.
On an https share host the cookie is named with the `__Host-` prefix, so the browser accepts it only from the share host itself: another host under the same parent domain, the content host included, cannot plant a session the share host would read or that sign-out would leave behind.
On plain http, as on the local cluster, browsers refuse that prefix, so the cookie keeps its bare name there.
Signing out ends both that session and the identity provider's, so "switch account" on the no-access page really switches.
A visitor with no session first gets a small page that sends the browser to sign-in with the fragment of the link added to the return path, because the identity provider's sign-in form drops the fragment.
The return path accepts a fragment of printable ASCII after a share page or an Environment's front door, and the callback sends the browser back to it.
Every restricted response is marked private and uncacheable so no shared cache replays it to the next visitor.

**The artifact frame.** A share page is two documents from two origins.
The outer page, on the share host, is platform chrome (title banner and source download); the inner document is the user content, loaded from the content host in an iframe.
The browser's same-origin rule is the boundary: artifact code runs as the content origin, so it can neither read the share session cookie nor call the share host as the signed-in viewer.
The sandbox blocks top-level navigation and forms, but permits scripts, same-origin access and unsandboxed popups: it does not provide an independent origin boundary.
A popup the artifact opens is a normal top-level tab, an app-origin one included, and the artifact cannot read it: its document never runs on the app's origin, so the two are cross-origin.
The content host agrees to be framed only by the share origin, and serves raw bytes under a sandbox directive so a document opened directly cannot run either.

**Fragment links.** A page can open an item named in the URL fragment (`/a/<slug>#C-35`), and only the share page's own address carries the fragment of a shared link: the server never sees it.
So the share page gives the frame its address from a script, as the content address plus the page's fragment, and the frame loads once.
When the page's fragment changes later, the frame follows it without loading the document again.
A frame that changes its own fragment does not change the page's address.

**Printing.** The browser's own print (Cmd/Ctrl+P or its menu) prints the whole artifact, not only the part in view.
The frame is sandboxed without modals, so the artifact's document cannot print itself, and the browser prints the outer page even when the keyboard focus is inside the frame.
Instead every document the frame renders reports its content height to the page around it, and on `beforeprint` that page stretches the frame to the reported height, so the browser breaks it across sheets.
A frame wider than a sheet keeps its layout width and is scaled down to fit, so its right side is not clipped.
A print stylesheet hides the banner and every other part of the page, and on `afterprint` the frame returns to its normal size.
The page takes a height only from its own frame's document, and the reported height grants nothing but a size.
The in-app preview prints the same way, without the app's navigation, chat or toolbar.

The content host cannot see the share session, so a restricted frame carries a **render token**: minted by the share page for exactly one artifact and its current version after the viewer passed, with a short expiry, redeemed by the content host on the document and on its raw bytes.
It is a short-lived, single-purpose bearer grant — not a session and not an identity; anyone holding it can replay it until expiry, after which a pasted frame address answers unauthorized.
A public frame needs no token, and the source download on the share host never does: it is gated by the share session like the page itself.

Rendering is entirely client-side — the server never compiles or sanitizes user content, it only wraps it:

- **HTML** renders as authored (links retargeted to open new tabs).
- **JSX** is transformed in the visitor's browser (babel-standalone) with dependencies resolved from public CDNs via an import map pinned to the versions Claude-style artifacts expect (react, recharts, d3, three, …).
- **Markdown** renders client-side through a sanitizer; **code and text** render as highlighted source.
- **Images** preview inline; other binaries get a download page.
  Raw bytes are served inline only for images — everything else is download-only, so no user-controlled document can execute on either by-link origin *outside* the frame.
  An artifact's type is the one its upload stated; when that is missing or generic — the `application/x-www-form-urlencoded` a plain `curl --data-binary` sends, for example — a fixed list of image extensions and PDF decides it, and a name never upgrades bytes to HTML or SVG.

A vendor file an artifact page loads from cdnjs states the hash of that file.

The viewer sends conservative headers (no-referrer, nosniff, framing pinned to the share origin) but deliberately no restrictive content CSP: the dedicated content origin provides origin isolation; the sandbox restricts specific browser capabilities.
No search engine may index user content: every response of a share page, the share sign-in routes and the content host, errors included, carries `X-Robots-Tag: noindex, nofollow, noarchive`, and both hosts answer `robots.txt` with `Disallow: /`.

Blob bytes relay through the api-server with constant memory: raw views stream store → response without ever buffering the object (the store is deliberately never exposed to the public side — no presigned links leave this origin), page renders buffer only size-capped text sources (anything bigger falls back to the download card), and the public folder listing is bounded.
What remains on the api-server per public view is bounded work: a small HTML wrapper, an indexed slug lookup, and pass-through bandwidth.

The viewer runs inside the api-server process — a deliberate, accepted trade-off for now rather than an oversight: origin isolation is real, but the event loop and DB pool are shared with the control plane.
The viewer keeps its dependency surface minimal (metadata reads, blob reads) exactly so it can move into its own deployment when sustained public traffic warrants it.
Interactive callbacks use the existing chat relay in the app; a viewer's calls on the share host use the two relay routes above.

## Publishing and download paths

```mermaid
flowchart LR
  harness[harness] -->|MCP tools| api-server
  browser[browser] -->|tRPC + upload route| api-server
  api-server -->|metadata| postgres[(postgres)]
  api-server <-->|blobs + presigned links| store[(object store)]
  harness -->|direct PUT/GET via gateway| store
  visitor[external visitor] -->|share + content host| api-server
  visitor -->|restricted: sign in| keycloak[keycloak]
```

- **Agents** publish through artifact tools on the per-agent platform MCP server (the same outbound MCP surface as channels, skills, and schedules).
  Small text content travels inline; anything bigger takes the **direct-transfer** path: the tool mints a short-lived presigned upload link, the harness PUTs bytes straight to the store through its paired gateway, and the create call references the completed upload.
  The platform verifies the upload (existence, size cap) before the artifact row lands, and an upload reference outside the caller's own staging namespace reads as unknown.
  Attribution is the mesh-verified agent identity — a harness cannot publish as another agent, and the same identity scopes every other artifact tool to the artifacts that Agent published.
  An Agent may be shared, so a person who talks to it must not reach, through it, what the owner's other Agents published or what the owner uploaded: another Agent's artifact, or an upload, reads as not found, to list, read, download, revise, share and delete alike, and a public one stays readable by its link as before.
  Folders belong to the owner's library, so an Agent lists every folder and files into any of them, each counted by the Agent's own artifacts, and renames or deletes only a folder that holds no artifact but its own.
  Reads mirror this: small text content returns inline, and a download tool mints a short-lived presigned link — signed for the same agent-dialed store authority — that the harness GETs straight into its sandbox (any kind or size, current or a past version), so work products published from one sandbox are consumable in another without transiting the conversation.
- **Users** publish from the Artifacts tab in the UI: bytes go through an authenticated upload route on the app origin (avoiding browser↔store CORS), then the same create call.
  Downloads answer with a presigned direct link when the store has a browser-reachable endpoint, a relayed blob otherwise.
- **Workspace files** promote into artifacts from the chat file panel: the browser already holds the file's text, so publishing is the ordinary user create/update call (with the upload route for content over the inline cap) plus two extra facts — the create attributes the artifact to the sandbox's agent (validated against the owner's agents), and both calls record the file's workspace-relative path on the artifact as its source path.
  The path is a plain label: the server never dereferences or validates it, and the UI uses it only to decide between creating a new artifact and publishing a new version of an existing one (among the agent's artifacts with a matching path, the most recently updated wins).
  The same label is settable through the MCP artifact tools.

## UI surfaces

- The library has a page of its own, **Artifacts** at `/artifacts`, which the sidebar's Artifacts destination opens; an artifact opened there docks in the side panel on the right.
  An artifact also has an address of its own, `/artifacts/<id>`, which opens that page with the artifact docked, the state a click on its row leaves; an id that is gone or not the owner's leaves the library and says in the dock that there is no such artifact.
  Pages outside an Agent's chat leave the side panel's **Artifacts tab** out, so the library is never open twice.
  In an Agent's chat the list is an **Artifacts section** in the column beside the conversation, under Files; it starts closed, and the agent menu's *Artifacts* opens it.
  In an Agent's chat the list holds that Agent's artifacts alone, with no way to switch to the whole library, because the library is one click away on its own page and an artifact is going to need explicit sharing before another Agent may use it.
  An upload from an Agent's chat is attributed to that Agent, so it shows in that list.
  Anywhere else the list is the whole library, and there each row names the Agent that published it, or the user for an upload.
  While the library holds no artifact and no folder, the page shows an introduction instead of the list, with Create agent and Upload artifact; a list that fails to load still shows the list's retry.
  The tab offers search by title and file name, upload, folder management (rename, delete, copy the folder's public link), sharing controls and a separate delete-after (retention) control.
  Folders are listed first and unfiled artifacts after them at the top level.
  The whole library lists every user folder, empty ones included; a list of one Agent's artifacts lists only the folders that hold at least one of them, because a folder belongs to the user's library and not to one Agent.
  That list still shows every folder while an artifact is dragged, so any folder can take the drop, and keeps a folder created there or dropped on in view, empty or not; the artifact menu's **Move** offers every folder.
  With the `environments` feature on, the owner's [Environments](environments.md#surfaces) are an **Environments** group above the folders, which folds like one, shown only while it has an Environment to show: in an Agent's chat that Agent's alone, and filtered by name with a search.
  The list and the page's introduction count them too, so an owner with Environments and no artifact sees the list.
- Opening an artifact docks a **preview** in the same tab, or, in a chat with both experiments off, in the panel docked beside the conversation; it reuses the chat file-viewer stack (markdown prose, highlighted code, inline images) and follows new versions as they are published.
  An owner can **change a text artifact's content** from the preview, which publishes a version like any other revision, so the artifact keeps its identity, its link and every earlier version.
  Only the current version is editable; a past one is read-only.
  Editing is bounded further by what the platform accepts in one inline write, which is less than it hands back to read — a document past that bound stays readable but offers no Edit, so no surface advertises an action the save would refuse.
  The version history is readable rather than merely steppable — each version says when it was written and who wrote it.
  Retention is reached from the artifact's own menu rather than the sharing dialog, and stays available whatever the artifact's visibility — it governs deletion, not the link.
  An artifact's visibility badge is also the control that opens the sharing dialog, so the state and the means to change it sit in one place; the rows lead with a visibility icon that opens it, the creator byline opens that Agent's chat, and every other action on a row stays behind a hover reveal.
  The docked preview's top bar shows only the actions users take most: the title, the version switcher, **Share** with the current visibility ("Private", "Restricted", "Public") and a chevron, which opens the sharing dialog, Download, **Open in new tab**, a ⋮ menu and the side panel's close X, which the docked preview in a chat with both experiments off does not show.
  The ⋮ menu holds the rest, in groups: Rename, which also changes the icon, and Move first; then **Edit source** and Start a new session, where the artifact offers them; then View source, for a rendered artifact, which shows its source in place of the preview and back; then Set expiration and Delete.
  Edit source names what it changes, the artifact's text, which may be Markdown as well as code, so it does not read as asking the Agent for a change.
  So opening an artifact is a place to start sharing or continuing it rather than a dead end, and the bar stays short enough to scan.
  It returns to the list from a back control and maximizes through the panel's edge tab, as an open file does; it has no full page of its own, because a wider panel or Open in new tab covers that.
  **Open in new tab** opens the artifact alone in the app, `/artifacts/<id>/view`, in a new browser tab, so the chat stays in the first one; `/artifacts/<id>` stays the library with the artifact docked.
  That page is the app signed in as the owner, not the share link, so it opens a private artifact too, which has no link; it shows the same top bar without Back, close and Open in new tab, which it has no use for, and an interactive page there asks its Agent in a Session of its own, as on the Artifacts page.
  Deleting the artifact a preview is showing closes that preview, and deleting it from its own page opens the Artifacts list.
- Folder membership is mutable and advisory: any artifact can be filed into any folder, moved to another, or taken out again from the library itself, so organising a library is not tied to the moment each artifact was published.
  Filing works from the artifact's menu or by dragging it onto a folder; a drag held near the top or bottom edge of the list scrolls it, so a folder off screen can still take the drop.
  Nothing reads membership as a claim about provenance.
  An agent files what it publishes itself: the artifact tools tell it to look at the user's folders first and pick the one that fits, else leave the artifact ungrouped rather than create a folder nobody asked for.
- The chat file panel's toolbar carries a **Create artifact / Sync to artifact** action that publishes the open file as above and switches the dock to the resulting artifact; binary and oversized files are excluded.
- In a chat the preview shares one dock with the sandbox file viewer, so opening either evicts the other.
  The dock belongs to the chat it was opened in: switching Agent, going back or leaving the chat closes it, and so does entering a chat; moving between pages outside a chat keeps it open.
  Whatever displaces or closes an unsaved edit asks first — opening another item, dismissing the surface, and every navigation that leaves the chat, the browser's back and forward included; keeping the edit stays where the user was.

## Lifecycle and cleanup

Deleting an artifact removes the metadata row and all version rows in one transaction, then deletes the blobs best-effort — a failed blob delete can leave an orphaned (unreachable) object in the store, never a dangling row.
The database enforces the composition with foreign keys: version rows cascade with their artifact, and folder deletion detaches its artifacts.
Deleting a folder ungroups its artifacts (their share state is untouched).
The **retention sweep** runs as a scheduled platform periodic job (its own queue and worker lane) — one execution per period across replicas, with the tick itself idempotent — and permanently removes artifacts — private ones included — whose retention date passed more than the grace window ago.
Agent deletion does **not** touch artifacts — attribution simply points at a name that no longer resolves.

## Domain events

Every mutation raises a domain event on the in-process bus.
They are advisory and non-durable: nothing here is the system of record, and no artifact event reaches the security audit trail.

Two different consumers read them, and the split matters because the same moment can produce both:

- **Live updates.** Create, update, delete, and folder changes exist so an open browser refreshes without polling.
  They fire on every mutation, including ones no person asked for — the retention sweep deletes artifacts on a timer and raises a delete like any other.

- **Usage.** Publish, share, view, and delete are recorded as [Activity Events](usage-tracking.md).
  Share is raised only on the transition *out of* private — into public or restricted alike — so neither extending retention, moving between the two shared states, nor revoking a link counts as sharing.
  A view is what places an opening in time — the artifact's own counter is a lifetime total that cannot say when, or whether the link was opened at all after some date.

  Only the person-driven ones are recorded.
  An event carries an actor exactly when a person caused it, and the usage subscriber ignores anything without one, so the timer sweep's deletes never reach the activity log even though they raise the same event.
  That rule is what keeps machine activity out of every number on this page.

A publish carries the agent it is attributed to and the surface it came through, and the two answer different questions.
Attribution says whose library section the artifact lands in — a person promoting a workspace file publishes with the sandbox's agent attached.
The surface says who filed it: agent publishes arrive over the per-agent MCP server, person-driven ones over the browser's tRPC surface, so the person-or-agent question is asked of the surface, never of the attribution.

## Where the code lives

- Contract (types, schemas, tRPC router): [`packages/api-server-api/src/modules/artifact-library/`](../../packages/api-server-api/src/modules/artifact-library/)
- Implementation (service, repository, share and content apps, share sign-in, render and relay tokens, renderer, MCP tools, sweeper): [`packages/api-server/src/modules/artifact-library/`](../../packages/api-server/src/modules/artifact-library/)
- Blob storage port it consumes: [`packages/api-server/src/modules/artifacts/`](../../packages/api-server/src/modules/artifacts/)
- UI (side panel tab and docked preview): [`packages/ui/src/modules/artifacts/`](../../packages/ui/src/modules/artifacts/)
- Share and content host wiring (ingress rules, env, share Keycloak client): [`helm/`](../../helm/)
