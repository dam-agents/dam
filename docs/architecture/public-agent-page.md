# Public Agent Page

Last verified: 2026-11-30

## Overview

The **Public Agent Page** is the one Platform surface that renders for a visitor with no login.
It exists because of a specific dead end: an Agent posts in a shared Slack conversation, someone who is not its owner clicks the link in the [Agent Footer](channel-turns.md#the-agent-footer), and the platform told them the thing did not exist.
It does exist — they hit an access boundary, and nothing on the page said so.

So the page is built as a **conversion surface, not an error page**.
For most people in a shared conversation it is the first and only Platform screen they will ever see, so it names the Agent, names its owner, says what the install is, and invites the reader to create an Agent of their own.
Treating it as an error state is the mistake it was created to fix.

It is reached from two places: the Agent Footer under every Slack post, and the authenticated chat route, which redirects here when a signed-in visitor turns out not to be able to read the Agent.
That second path is what closes the boundary for signed-in non-owners, who would otherwise still hit the dead end.
It has to leave the app by full navigation rather than an in-app route change: the public entry is chosen from the path during bootstrap, so a history push would keep rendering the authenticated tree and never reach this page.
Two consequences follow from it being a navigation and not a route change.
The surface it leaves stays rendered until the browser lands, so it is covered while that happens — an Agent the visitor cannot read must never present an interactive chat.
And a **deleted Agent the app knows about is remembered and never redirects**: an Agent that is gone and an Agent that is someone else's read the same to the app, so without that, deleting your own Agent would throw you out onto its public page.
The app knows about a delete the visitor started, and about an Agent that drops out of their Agent list, as one deleted in another tab does; an unreadable Agent it knows is deleted sends the visitor home instead.
The redirect marks the URL with `from=app`, because the page cannot tell who is asking but the app can: the generic page then says the Agent is unavailable or not shared with the visitor and offers the way back, instead of asking a signed-in visitor whether they have an account.
The marker changes only wording, never what the page reads or discloses.

## Trust boundary

The page is **unauthenticated and served from the app origin** — the same host as the rest of the UI, not the artifact share host.

The by-link hosts belong to artifact sharing: the share host serves platform chrome and a separate viewer identity, while the content host executes untrusted user content ([artifact-library](artifact-library.md)).
This page contains only first-party markup and belongs to the app's public entry.
Public access alone does not make a page part of the artifact-sharing boundary.

The page is rendered by the SPA rather than server-side, which puts the trust boundary **inside client bootstrap**: normal bootstrap ends in an unconditional redirect to Keycloak, so the public path has to be recognised and returned from before authentication runs.
That carve-out is a security boundary, not a routing convenience — it is the one branch that reaches a render with no user — and it is pinned by specs asserting every authenticated path the matcher must refuse.
A public entry that widened by accident would drop an anonymous visitor into the authenticated tree.
Bootstrap also has no error page to fall back on: a throw before the first render is a blank document, so the page paints its shell before it reads, and a path the matcher cannot decode is answered as an unknown id rather than raised.

## Nobody is identified

Access tokens live in session storage, so a plain navigation carries **no credential** and there is no app-origin cookie.
The api-server therefore cannot tell an owner from a stranger on this request, and the page **does not try**.

That is a deliberate ceiling, not a gap to close later.
There is no auto-redirect for owners, because recovering identity on a navigation would mean a silent-auth round trip on every stranger's visit — cost and a Keycloak dependency on the one surface that must render for people who have no account.
Instead the page offers the owner a link into the app and lets normal authentication happen when they take it.

The page therefore has exactly **two states**, chosen without reference to who is asking:

- **named** — the Agent exists and holds at least one Channel Binding: its name, its owner, the pitch, the calls to action.
- **generic** — everything else: the same page, minus the Agent's name and owner.

## What the page exposes

An Agent is named only when it holds **at least one Channel Binding**.
Holding a binding is what makes an Agent's name shared information — its posts already carry that name into a conversation full of people — so the binding is the disclosure the page rides on rather than a new one.

Everything else renders the **generic page at HTTP 200**: an unknown id, a real Agent with no binding, a deleted Agent, and a read that failed are indistinguishable to the reader.
A failure answers 200 for the same reason the others do — a 500 on one id and a 200 on every other one is itself an answer about which ids exist — so every path out of this route ends in a page, never an error.
Two properties follow, and both are the point:

- **The URL is not an oracle.** No status code, latency, or body difference tells a prober which Agent ids exist, so the page cannot be walked to enumerate the install.
- **A stale link still lands somewhere useful.** A link under a deleted Agent's old post degrades to the pitch instead of a 404.

Read responses are uncacheable, so nothing downstream can turn the generic answer into a stored one that later contradicts a named one.

**Accepted consequence: releasing a binding retroactively blanks every historical Slack link in that conversation.** The Agent's old posts keep their footers, but those links now render the generic page, because being named follows the binding as it stands *now*, not as it stood when the post was made.
This is correct behaviour and it will be reported as a bug.
Making it not happen means either keeping a name public after the binding that justified it is gone, or recording per-post disclosure state — the first breaks the rule above, the second buys very little.

## Read path

**Public reads never reach the Agent's own record unbound.** An Agent's name lives in the Agent Store — on its custom resource where an install has not switched its authority — so the naive implementation lets anyone with a shell drive reads of the fleet at whatever rate they like, on the one endpoint with no principal behind it to rate-limit against.

Caching does not substitute for fixing this, and the reason is worth stating because it inverts the usual intuition: **Agent ids are unguessable, which cuts the wrong way.** Every probe of a random id is a distinct cache key and therefore a *guaranteed miss*.
A cache in front of a read-through would pass essentially all hostile traffic through to the fleet's record while absorbing only the repeat views of genuinely shared links.

So the page reads an owner-agnostic **Postgres projection** of the Agent's name and owner, held by the Agents context.
The binding check gates every read *before* either the projection or the Agent's own record is consulted, so those reads are bounded by the number of bound Agents rather than by request volume.
A miss is only ever paid once per Agent: a view that finds no Agent behind a binding writes a **tombstone** row, so the negative answer is stored too.
That matters because a Channel Binding can outlive its Agent — channel cleanup swallows a failed delete and leaves the row — and without a stored negative every view of such an id would reach the Agent's record again.
A read of the Agent's record that *fails* is not an answer either way, so it writes nothing: the view degrades to the generic page and the next one tries again.
Both halves matter.
A hiccup that tombstoned would blank a live Agent for good, and a hiccup that escaped as a 500 would make the status code vary with which ids are real, which is the oracle this page is built to deny.
The owner's **display name** is resolved from the identity directory for display, and a failed lookup omits the owner line rather than failing the page.
It is a name and never the email: the identity directory holds a real mailbox, and this is the one page anyone holding a shared link can read, so an Agent whose owner has no name on record gets no owner line at all.
The same display name reaches the Agent on its [channel turns](channel-turns.md), together with the owner's linked Slack identity, which this page does not show.

Three mechanisms keep the projection current, each with **one** job:

| Mechanism     | Job                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Lazy fill** | Fills a missing row on first page view, behind the binding check, and tombstones the id when the Agent is gone. This is the entire backfill story — there is no migration backfill and no boot walk, because an Agent nobody has ever looked up costs nothing to not have.                                                                                                                                             |
| **Saga**      | Keeps a **bound** Agent's row current as it is created and updated, and pre-warms the row on a bind, so the first click after a bind is already warm. Create and update ask whether the Agent is bound first: the page never names an unbound Agent, and a row nothing can reach still costs the reconcile a read of the Agent's record. A bind is the exception that writes without asking, being itself the binding. |
| **Reconcile** | Periodically refreshes rows **that already exist and are still bound**. It does not scan bindings looking for Agents to add — that is lazy fill's job. Its only purpose is catching a replica that died between the definition write and the projection write.                                                                                                                                                         |

Deletion belongs to none of the three: the agent cleanup retires the row on every deletion path ([persistence § Lifetime](persistence.md#lifetime)), and the deletion event is only a notification here.
Nothing ever removes a row, so a delete inserts no tombstone; the leftover-binding case is already bounded by lazy fill's tombstone on first view.

Reading them as interchangeable is the failure mode: if the reconcile grows a binding scan it becomes a fleet-wide walk of the Agent Store, which is the thing the projection exists to prevent.

**The usage-tracking `agents` table cannot serve this page.** It is the obvious-looking home — it already mirrors Agent ownership into Postgres — but it belongs to [usage-tracking](usage-tracking.md), whose premise is pseudonymized identifiers, so it hashes its owner column on write.
A hash cannot be resolved back to a person, which is the one thing this page needs the owner column for.
Extending that table for this would mean either storing the real identifier in a table whose contract says it holds none, or giving up naming the owner.
The projection stores the real identifier instead, exactly as channel bindings already do ([persistence](persistence.md)).
