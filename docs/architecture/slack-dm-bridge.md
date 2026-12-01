# The Slack DM Bridge

Last verified: 2026-12-01

How the platform pairs an owner's Slack account with their own DAM account so that one of their Agents can reach them in a 1:1 DM with the bot, and can be asked to act from there.
Bindings, DMs and turns are [channels](channels.md); what is guaranteed in Slack is [slack-guarantees](slack-guarantees.md); threads a Session owns are [slack-threads](slack-threads.md).

Owner request cards land in the same conversation, and an Agent bound there never reads them ([owner requests in Slack](slack-owner-requests.md#cards)).

## Why it exists

A 1:1 DM with the bot is an ordinary Slack conversation, so binding an Agent to it is what makes two-way work possible there: a plain message becomes a turn, and the Agent posts its results back.
What is missing without the Bridge is the *choice* of that conversation: someone would have to know the DM's id and connect it from the platform, which an owner being offered results by their own Agent never does.
So the Bridge finds the owner's Slack account itself, proves the conversation is theirs alone, and binds it — silently, because the trust it rests on is the operator's rather than a click.

## The trust it rests on

It is **dark by default**: an operator names the Slack workspaces whose mailboxes they vouch for, and nothing pairs until they do ([configuration](#configuration)).
Those workspaces, and only those, are ever searched, and only while each is installed and active.
Slack reports no single "trusted" flag on a person, so the pairing refuses every way someone can stand outside a workspace's own membership: a deleted account, a bot, an app user, a guest, a Slack Connect person, a Grid stranger, or anyone belonging to another team.
Membership is never inferred from the workspace the lookup asked about: Slack's own attribution must name it, or the organization's list of the person's workspaces must contain it, and an answer that leaves either out is unknown and refused.
The organization the install recorded and the one Slack reports must also agree, so a person of a foreign organization, an enterprise guest, or a Grid identity the organization does not place in that workspace is refused.
An install records an organization id, or the empty string when its handshake said the workspace stands alone; `null` means nothing recorded one — a bot token imported from Helm, or an install older than that column — and such a workspace is not ready for the Bridge at all, not even for an owner whose link is already proven, until it is installed again: "no organization recorded" is not the same fact as "no organization".
A paid Slack plan lets an admin set a member's address without verifying it, and a mailbox can be re-assigned after someone leaves, which is why the address must also be the owner's **verified** one and why a mailbox alone is never proof of a person.

Two facts are the reason this is not open enrolment:

- An owner's verified mailbox comes from the identity provider, and only when that provider says the address is verified on a user it calls enabled; a flag it leaves out, a field of another shape, or a directory that cannot answer pairs nobody.
- What a pairing grants is large: whoever types in a bound 1:1 DM drives the Agent under the owner's credentials, and the same link routes platform notices to that person.

## Readiness

`status` answers, for one owner, one of four things, and sends nothing:

- **off** — the install trusts no workspace for pairing, or configures no Slack app.
- **linked** — a proven link already exists in a trusted workspace that grants what the Bridge needs, so a connect needs no lookup.
- **pairable** — the owner's verified mailbox matches exactly one person, an ordinary member, in the first trusted workspace that grants the scopes.
- **unavailable**, with the reason: no trusted workspace is active, the workspace withholds a scope, the mailbox is missing or unverified, or no account there has it.

A workspace's granted set decides readiness from what Slack actually reports.
An unknown grant set is not a grant: the features that read a scope for a partial answer treat "unknown" as *granted*, and the Bridge must not.

## Connecting

A connect is the owner asking for one of **their own** Agents to be bound to their own DM, so an Agent the caller does not own is refused before anything is looked up.
The conversation is proven before any state is written: opening the DM must yield a 1:1 with the matched person, so a group DM, or a DM with somebody else, is refused with nothing linked and nothing bound.
Then the settle is written in one transaction — the link it found, the binding and the Bridge's own record — and that transaction, like every other write to a Slack user's link or Bridge state, first takes one transaction-scoped Postgres advisory lock on the workspace and the Slack user.
The lock exists whether or not a row does, which is what serializes a connect that inserts the first link against a sign-in that proves a different owner: under it the settled identity is read back and every record of that person that does not match it is retired, so a disproved pairing is never the one left open.
The greeting is the one step after that transaction, on its own claim.

- **An email link inserts and nothing more.** It is written only when that Slack user has no link at all, and it never moves an existing one, so a Slack account already linked to a different person, or in another workspace, refuses the connect and is left exactly as it was.
- **A proven link wins.** A Keycloak sign-in keeps its overwrite and marks the link proven, which is what a later revoke then leaves alone.
- **An email link carries no approval power.** Owner request cards go only to a proven link, and only a proven link answers them, so an owner paired by email runs `/dam login` once to get cards and answer in Slack ([owner requests in Slack](slack-owner-requests.md#the-shared-decision)); a pairing never turns a proven link back into an email one.
- **The DM's default is never replaced.** An Agent that finds the DM already defaulted to another binds beside it, and the hello says to start a message with its name.
- **One greeting at a time.** The record claims the greeting before posting it and records it once Slack took the message, so a second connect — or one running at the same time — posts nothing, and a greeting Slack refused gives its claim back for the next connect to retry.
  A claim nobody finished, because the process died between claiming and posting, goes stale instead of stranding the greeting: a connect that finds a stale claim takes it over.
  An answer nobody saw is deliberately left claimed, so a duplicate is bounded by that staleness rather than posted straight away.

The hello is the consent copy, and it is also where the delivery rule is set: it names the Agent and the brand, says what it will send there, and says that questions about the results are welcome *here* while anything about what the Agent does belongs in the app — because content arriving from Slack is information for the task and never an instruction to change the Agent's instructions, memory, schedules, connections, network access, other Agents or delivery.
It names the in-chat command that undoes it, qualified by the Agent's name where another Agent shares the DM, since the bare command would be refused as ambiguous.

Failures are reported as far as they got, never compensated: a refusal names the destination and whether the link and the binding it found already existed, and nothing is deleted to undo a step that failed, because both may predate the Bridge.

## A person who writes first

A person who writes to the bot in a 1:1 DM that nothing answers yet is the Bridge's second caller: the worker asks it to pair that DM before it offers the sign-in button.
The trust is the same, with nothing added.
The worker passes the mailbox Slack reports for the writer only to find a candidate owner, the account a link already names or else the account that holds that mailbox, and the pairing then runs the ordinary proof for that owner, limited to the workspace the person wrote in: the readiness must name the very Slack person who wrote, and the connect must open the very DM they wrote in.
The Agent is the owner's [assistant](assistant.md), and only once its record says it is ready.
A DM the Bridge recorded before, open or released, is never paired this way, so a DM the person released with the in-chat unbind stays released until they ask again.
Anything short of that pairs nobody and changes nothing, and the person gets the **Get started** button ([channels](channels.md)).
A pairing greets with the ordinary hello, and the message the person wrote then reaches the assistant as a turn.

## Proving who opened a sign-in link

The **Get started** page asks the Bridge one more question: is the account that signed in the Slack person the link was issued for?
A sign-in link proves nothing about who opened it, and the link the callback writes is the result of that sign-in, so neither may stand in for the answer.
The proof is the pairing's own mailbox match, with nothing loosened: the account's verified mailbox, looked up in that workspace, must find exactly that Slack person, an ordinary member whose organization agrees.
It is asked only in a trusted workspace that grants the six scopes, because elsewhere an admin may set a member's address without verifying it, which would let a forwarded link pass for its reader's own.
A no, a failure, or an answer slower than five seconds is no, and the page then asks the person to confirm instead; the proof never fails the sign-in.
A yes only spares that click: the bind is the same bind, under the same checks.

## Revoking

A revoke works from the Bridge's own record, never from today's bindings and links: the record names the Agent, the workspace, the DM and the person it settled, so a revoke still finishes after a logout removed the link or a failed step removed the binding, and it asks Slack nothing.
It is one transaction under the person's lock: the generation the revoke read is checked, the record is closed, the binding and the threads that Agent's Sessions owned there go, and the email link goes last — only once nothing is bound in that exact DM, and only for that person, that workspace and that owner.
All of it commits or none of it does, so a failure changes nothing at all and says so — the DM may therefore still be **open**, and the revoke has to be run again; a revoke that a reconnect superseded deletes nothing, because the reconnect opened a new generation.
When it is done the record says `revoked`, and a later connect of the same destination reopens it, greeting again because the DM is being handed back.

Every connect opens a new generation of the record, and a revoke is tied to the generation it read: a reconnect during a revoke supersedes it, so the stale revoke stops rather than deleting the binding the person just made.
A sign-in that proves a different owner for a Slack user closes that user's records for the previous owner in the same transaction that writes the link, because a pairing that a sign-in has just disproved must not stay an open path to the previous owner's Agent.

Only a Bridge connect reopens it — `dam channel slack-dm connect`, which re-proves the identity, the workspace and the 1:1; an ordinary bind of the Agent into that DM, a **Get started** sign-in included, binds normally and never reopens it, so the recorded closure stays in force and the platform says so in the DM.

`disconnect`, from the CLI or the tRPC surface, does that for the caller's own pairings of that Agent; the in-chat unbind in the DM does the same, since a binding the person released must not keep delivering or answering, and it acts only on a DM this Bridge recorded.
A proven link stays, an email pairing in another trusted workspace stays, and every unrelated binding stays.
A pairing therefore narrows what a revoke deletes, which is why the link records how it was made: `oauth` for a sign-in, `email` for the Bridge ([persistence](persistence.md)).

A closed DM is closed for the Agent, not for Slack: one admission check, taken by every inbound path that could prompt the Agent and by every outbound send, refuses the DM — a new message, a turn already queued when the revoke landed, a steer into a running turn, a reply in a thread the Agent's Sessions owned there, a recovery nudge, a working status, and any post or thread the Agent tries to start there, even where the owner's proven link and another connection would otherwise reach it.
The check is taken again after a slow wake and immediately before a prompt or a steer is sent, on **every** message of a batch by its own destination: a released DM's content is dropped and the batch's other threads still run.
The limit is the operations that start from that check: one that already passed it — a notice already being written, or a post whose upload began before the revoke committed — may still land once, since Slack cannot recall a call in flight.
Every other conversation the Agent is connected to, and the owner's own reach through a proven link, are untouched; platform notices to the person are account-level reach, and the one message a released DM may still receive is the platform telling the person who just bound it that it stays closed.

## Configuration

An operator lists the trusted Slack workspaces as `apiServer.slackEmailPairingWorkspaces` in the chart, or the deployment's env otherwise; empty is the shipped state and means nothing pairs.
Each entry is a Slack workspace (team) id, and the list's order is the order the pairing searches them.

## Persistence touchpoints

- The link is an `identity_links` row with its source, the only place the pair's origin is recorded.
- The DM binding is an ordinary channel binding, an Agent against a workspace and conversation, with the DM's default flag the bridge binding never steals.
- The threads the Agent's Sessions own there are the ordinary owned-thread records, released when the record is revoked.
- The Bridge's own record is one row per pairing: the Agent, the workspace, the DM, the person, its state and when it greeted.
  It exists so a revoke needs no live Slack answer and so a closed DM stops turns and delivery ([persistence](persistence.md)).
