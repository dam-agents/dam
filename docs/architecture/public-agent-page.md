# Public Agent Page

Last verified: 2026-12-02

The **Public Agent Page** is the one Platform surface that renders for a visitor with no login.
Someone who is not an Agent's owner lands here from the link under its Slack post.
For most of those people it is the only Platform screen they will ever see.
So the page names the Agent and its owner, says what the install is, and invites the reader to create an Agent of their own.

## How it works

### A conversion surface, not an error page

Two places lead here.
The first is the [Agent Footer](channel-turns.md#the-agent-footer) under every Slack post.
The second is the signed-in chat route: a visitor who cannot read the Agent is sent here, so a signed-in non-owner meets the page too.

That second path is a full navigation, not an in-app route change, because the app picks its public entry while it starts.
The app covers the chat it leaves until the browser lands, so an Agent the visitor cannot read never shows an interactive chat.
An Agent the app knows the visitor deleted is never redirected here, and sends the visitor home instead.
Without that, deleting your own Agent would throw you out onto its public page.
The redirect marks the address as coming from the app.
That changes only the wording: the page then says the Agent is not shared with the visitor and offers the way back.

### Nobody is identified

Access tokens live in the browser's session storage, so a plain navigation carries no credential.
The api-server cannot tell an owner from a stranger on this request, and the page does not try.
Recovering identity would cost a silent sign-in round trip on every stranger's visit, on the one surface that must render for people with no account.
So the page offers the owner a link into the app, where normal sign-in happens.

The page has two states, chosen without reference to who is asking:

- **named**: the Agent exists and holds at least one Channel Binding, so the page shows its name, its owner, the pitch and the calls to action;
- **generic**: everything else, with the same page minus the Agent's name and owner.

### What the page discloses

An Agent is named only while it holds a Channel Binding.
Its posts already carry its name into a conversation full of people, so the binding is the disclosure the page rides on, not a new one.

An unknown id, an Agent with no binding, a deleted Agent and a read that failed all render the generic page with the same success status.
So no status, timing or body tells a prober which Agent ids exist, and a stale link still lands on the pitch rather than an error.
Responses are not cacheable, so nothing downstream can store a generic answer that later contradicts a named one.

Releasing a binding blanks every older Slack link in that conversation, because being named follows the binding as it stands now.
This is accepted and correct, though people will report it as a bug.

The owner line shows the owner's display name from the identity directory, and never an e-mail address.
An owner with no name on record gets no owner line.

### Reading without loading the fleet

The page has no principal behind it to rate-limit, and Agent ids are unguessable.
That makes a cache useless against probing: every random id is a cache miss.
So the page checks the binding first, and only then reads a small Postgres projection of the Agent's name and owner.
Reads are therefore bounded by the number of bound Agents, not by the number of requests.

The projection is filled lazily on the first view and kept current while the Agent is bound.
A view that finds no Agent behind a binding stores a tombstone, so a binding that outlived its Agent costs one lookup, not one per view.
A read that fails stores nothing, so a passing fault never blanks a live Agent for good.
The Agent's cleanup removes its row on every deletion path ([persistence](persistence.md#lifetime)).

## Security

The page is served from the app's own origin, not the artifact share host, because it holds only first-party markup.
It renders in the browser app, so the trust boundary sits inside the app's start-up: the public path is recognised before sign-in runs, and every other path still signs in.
Tests pin every signed-in path that the public matcher must refuse, so an accidental widening cannot drop an anonymous visitor into the signed-in app.

## Guarantees

- The page names an Agent only while that Agent holds at least one Channel Binding.
- Every request to the page ends in a page, never an error, and no response tells which Agent ids exist.
- The page shows the owner's display name, never their e-mail address.
- The address marker from the app changes wording only, never what the page reads or discloses.
- A public read checks the binding before it reads the projection or the Agent's own record.

## Related

- [channel-turns](channel-turns.md): the Agent Footer that links here.
- [channels](channels.md): Channel Bindings.
- [artifact-library](artifact-library.md): the separate share host for artifacts.
- [persistence](persistence.md): how an Agent's records are cleaned up.
