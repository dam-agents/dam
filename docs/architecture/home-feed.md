# Home feed

Last verified: 2026-12-04

Home answers one question: what has happened since you last looked, and what still needs you.
It is the first surface a user sees, and the only one that spans every Agent they own — including the ones that are asleep.
Two surfaces read it: the sidebar's **Sessions** section lists the newest Sessions of every Agent, and the **approvals bell** lists what waits on the user's decision.
The bell sits in the page's own top corner, and opens Approvals as a drawer over the page.
The [Get started](getting-started.md) checklist sits in the sidebar footer, so it is no surface of this page.
In an Agent's chat the bell sits in the thin strip across the top of the chat and opens that same drawer.

## What Home reads

Three sources sit behind the feed, and they are deliberately different kinds of thing; [default-model notices](#default-model-notices), [outage alerts](#outage-alerts), [sub-agent questions](#sub-agent-questions), the [cost review offer](#cost-review-offer) and the [security check alert](#security-check-alert) are read beside them.

**Approvals** come from their own table: a decision is genuinely pending until someone makes it, so it is durable state the api-server owns outright.
A spend-limit question is an approval too, but it belongs to no session: its card offers only "Continue", and it stays open until the next UTC midnight ([spend-limits](spend-limits.md#continue)).
A rule an Agent proposes is an approval too ([security-and-credentials](security-and-credentials.md#hitl-ext_authz)): its card shows the rule and the Agent's reason, offers "Allow", the whole host or "Decline", and, with the `chat-network-approvals` [internal feature](features.md) on, shows in the Agent's chat beside its held network requests.
The rules an Agent asks for on one of its sub-agents or Environments share one card, named after the asking Agent: a line per rule with its own "Allow" and "Decline", one button that allows them all, and, for a rule wider than the Agent's own, "Allow, and stop asking", which turns on the Agent's switch for its children's network access ([invocations](invocations.md#spawning)).
A one-off sub-agent whose start is held for such a rule shows as "Waiting for you", not as working.
So is a held web search ([web-search-control](web-search-control.md#the-hold)): its card shows the query, or that the model chooses it, offers to allow or deny it once or always, and shows in the Agent's chat beside its held network requests.
So is a held call of an MCP Connection's tool ([security-and-credentials](security-and-credentials.md#hitl-ext_authz)), which takes approve once and deny once only.
Its card names the tool and the Connection and shows the call's arguments as JSON, or what the Connection's Template renders for that tool ([connections](connections.md#connection)), and shows in the Agent's chat beside its held network requests.
Arguments larger than the approval keeps show cut, with a line that gives their full size; once the approval settles they are gone, and the card says so.
A tool approval — the harness asking to run a tool — is written by two paths into one row.
Its card offers only the choices the harness offered for that request: a verdict reaches the harness as the option of its kind, and one with no such option would cancel the tool call, so a request with no "always" option, such as Bob's writes to its own settings, offers no "Always allow" or "Always deny".
The chat relay mirrors the prompt while a client engages the session, and the agent-runtime reports it over the runtime channel when no client does, so a request in a session nobody has open is on Home as soon as the agent asks.
Both use the same row id, so a client that engages later joins the row and it keeps the time the agent asked.
The runtime reports the end of every permission request it held, watched or not: an answer settles the row on the verdict the harness actually got — the runtime accepts one answer, so it, not the path that wrote the row, decides what the record says — and a request it dropped unanswered — its ten-minute wait ran out, or the session was reset ([sessions](sessions.md)) — expires it.
The end can arrive before the row: the relay forwards a prompt before it records it, so a session that resets in between leaves an end with nothing to settle.
Such an end settles the request's row all the same, which keeps a late write from turning a request that is over into a decision Home still offers.
**Live agent state** says which Agents are awake right now, and comes from the same view of the fleet that feeds every other surface.
**Sessions** come from the attention record — a per-owner, server-side account of the sessions that have asked for attention.

The record exists because the Agent cannot answer for itself.
Session state is agent-owned (see [persistence](persistence.md#the-machine-disk)), so a hibernated Agent has nobody to ask, and before the record Home simply could not show what happened on an Agent that had since gone to sleep.
Waking every Agent to render a list would be absurd — it would defeat hibernation for the one surface a user opens most.

## The record and its boundary

One row per session, filed under the owner who should see it.
The row carries enough to render a feed card and to decide whether it is unread: when the session was last active, when it was last seen, whether it was working at capture time, how it was started, who started it (its Session Starter, see [agent editors](agent-editors.md#who-did-what)), which harness ran it, and the thread key that names the Slack channel or Telegram chat it came from.
The card resolves that key to a name on the client, from the channel list every Agent already carries and the Telegram chats of the Agents on the feed, so the record stores no channel names that could go stale.

The boundary matters more than the contents.
**The Agent remains the sole source of truth for which sessions exist** — the record is never consulted to decide that, and nothing reads it to decide whether a session is real.
It is a notification ledger, not a session store.
A missing row therefore means only one thing: nobody was told about that session.
It never means the session is gone.

One reader outside Home shows the rows: an Agent's session list, while that Agent cannot answer for itself — asleep, or still waking.
It shows its owner the rows filed for that Agent as a **provisional** list, and replaces it with the Agent's own list the moment the Agent answers.
The UI asks the Agent for that list once the Agent shows as starting, not first at Ready: the agent's tRPC relay holds the ask while the wake runs, and an ask it refuses, or a hold that fails, is asked again when the Agent turns Ready.
Nothing acts on a provisional row as proof the session exists: opening one asks the Agent, which still decides.
Rename and Delete on a provisional row wake the Agent and run once it answers, so the Agent still decides; a Delete asks its confirmation before the wake, and an Agent that stops before it answers changes nothing.
The sidebar has one list of Sessions, the **Sessions** section, and two views of it.
In **All agents**, the default view, the Agents section lists every Agent and no Agent lists Sessions of its own; the Sessions section lists the record's rows for every Agent the user owns.
A click on an Agent opens its **agent view**: the other Agents and Shared with me hide, **All agents** shows above the selected Agent, the Sessions section lists only that Agent's own list, and the page opens the Agent's new-session page, with its Files and Artifacts sections as this browser last left them (closed at first).
A click on the selected Agent opens its new-session page again; only All agents leaves the view.
All agents scrolls the list to the open Session's row, in Pinned or Sessions, when that row is already loaded, and moves keyboard focus to the row of the Agent the user came from; it never loads another page to find the Session.
The view lives in the page and is not kept: a reload opens All agents.
Opening a Session from the list never changes the view, and leaving the chat for another page keeps it; when the chat moves to another Agent's Session from outside the sidebar, by a link, a notification or the palette, the view goes back to All agents, so the open Session is always one the list can hold.

The agent view lists five Sessions, and each **View more** shows five more and moves keyboard focus to the first of them.
When the new rows come later, from the Agent's own list after its last known Sessions or from a Retry of a failed page, focus moves once they show.
Opening an agent view wakes a hibernated Agent once per open, as opening its chat does ([agent-lifecycle](agent-lifecycle.md#wake)), so its own list loads when it answers.
An open lasts until the user goes back to All agents: a sidebar that mounts again, or the mobile drawer's copy of it, does not wake the Agent again.
When it stays asleep, because its wake failed or is not allowed, and the record holds none of its Sessions, the list offers a retry that wakes it.
When the list's own first read fails, it offers a retry instead of "No sessions yet."
After View more, the list asks the Agent for further pages while its rows fall short of the next five and the Agent has more, and it stops offering more when a page brings no new Session or the Agent's cursor does not move.
One click asks for at most five pages, while the button says it is looking; then the button offers Keep looking, so a click never waits without end.

The sidebar lists Agents in one **manual order** the user changes, in All agents, by drag and drop or with Alt+Up and Alt+Down, oldest created first until they do.
An Agent the order does not name yet, a new Agent, joins the foot of the list, and neither a click nor activity moves an Agent.
Every Agent is listed, awake or asleep; nothing folds away.
An Agent's row shows a blue dot when one of its Sessions is unread in the record or in its own list already loaded, and a filter mark while its session filter is on; its hover actions are **New session** and the **Agent actions** ⋮ menu.
The menu holds Rename, Add to Slack channel and Add to Telegram chat where the installation has them, then Add editors and **Agent settings**, which opens the Agent's settings in a modal over the current view, then Delete, or Leave for an Agent Editor.
An item the viewer's Agent Permissions do not allow is hidden; Agent settings always shows.
A Shared with me row has the same menu, and New session only for a viewer who may start one.
A Delete or a Leave closes the Agent's settings modal and moves its chat to Home; any other view stays as it is.
A move stores the whole list as the user sees it, so the Agents the user did not touch keep their places too.
The api-server keeps the order per user, so it follows the user to every browser, and drops an Agent's entry when the Agent is deleted.
The order is only a list of ids: it never decides that an Agent exists, and an id that names nothing shows nothing.

**Shared with me** sits below the Agents in All agents and lists the Shared Agents of an Agent Editor.
A Shared Agent the editor may use sessions on opens the same agent view as an own Agent; any other opens its settings.
The record files no rows for an editor, so a Shared Agent's Sessions show only in its agent view, and when the editor's All agents list is empty it says so.

The Sessions are listed by **last activity, newest first**, and the user does not reorder them: a new Session, or a turn in an old one, puts that Session at the top.
A Session row shows its title in bold while it is unread, with no dot, and an approval dot while an approval waits on the user.
In All agents each row shows its Agent's avatar and name and its time, and after the time the email of whoever started the Session when that is not the viewer; in an agent view the Agent is not repeated.
Every row, in both views, has the same ⋯ menu, also on a right click: Pin session (Unpin session on a pinned row), Rename session, Export telemetry where the installation has telemetry, and Delete session; on a row the record lists, Rename and Delete wake the Agent first, as on a provisional row.

The Sessions section's filter keeps Sessions by status (All, Needs attention, In progress, Unread) and by type (Chat, Slack, Telegram, Artifact page, Schedule, Terminal); Needs attention is a Session with an approval waiting on the user.
The filter follows the view: All agents has one filter, and each Agent has its own for its agent view; neither changes the other.
Both are kept in the browser, so they survive a reload but do not follow the user to another device; both layouts share them.
An Agent's filter goes with each page request, so the Agent's runtime pages only the Sessions of the chosen types, and only those in progress or unread when that status is chosen.
The runtime cannot tell which Sessions need attention, so for that status the browser picks the matches from each page, and filling the next five may take several pages.
While an Agent's filter is on, its list names it and offers Clear filter; when none of the latest Sessions match, it says so and its button reads Look further.
The open Session stays in the list even when the filter would hide it, marked as open.
The sections scroll together, each header staying at the top while its section is in view.
The record's rows and the Agent's own list are both newest first, and each View more appends an older page, so the rows already shown keep their places.

That boundary is what makes the record safe to rebuild or discard.
Dropping it costs a user their feed history and nothing else; the next capture refills it from the Agents.
It is deliberately not in the [kept-on-purpose set](persistence.md#lifetime) that the session directory belongs to — the session directory is kept because spend must stay attributable, while the attention record is a convenience that may be thrown away.

## The producer

One lease-elected watcher writes the record.
It holds a session watch on every awake Agent in the install — not only the ones whose owner happens to have a browser tab open — and captures what it reads.

The notices it acts on carry no state.
A notice means "this Agent's session list changed, re-read it", the same contract every agent-sourced watch in the system uses (see [platform-topology](platform-topology.md#api-server)).
The watcher pulls the list, compares it against what it last wrote, and writes only rows that actually differ.
The comparison runs both ways: a session the Agent no longer lists has its row removed, along with any dismissal recorded against it.
That is what keeps the Agent authoritative for existence in practice and not just in principle — a deleted session stops being mentioned rather than lingering as a card nothing stands behind.
A backstop reconcile bounds the loss if a notice is missed, and Agents whose runtime image predates the watch surface are polled instead.
A watch that ends is held again after a growing delay, so an Agent that stopped sending notices is watched again.
A socket error also ends a watch and closes its connection: the client library keeps every failed reconnect in memory until one succeeds.
Re-holds due together share one re-list.
A capture that loses its watch writes nothing more, so a released watcher cannot overwrite the one that replaced it.
An Agent that has not yet reported its runtime features is polled too, so a poll often targets a machine that is still starting or will never start.
Each poll read is bounded in time and ends when the Agent leaves the watcher's list, so an Agent deleted before its machine answered does not leave a socket that retries until the replica restarts.
A live watch's read is bounded in time too.
When it does write, it emits the same per-owner invalidation hint every other domain emits, so open tabs re-read over the query path rather than being pushed rows.
The same pass reports a session that stops running to the [Kit Update](starter-kits.md#kit-update) reminder, which sends its one notice into that session.

Two consequences are worth stating plainly, because both are costs.
A busy Agent now reports whether or not a human is looking — the watch is no longer scoped to who has a tab open.
And the comparison state is in memory, held by whichever replica holds the lease: a row the retention trim removes is not known to be gone, so it is re-created on the next hold rather than staying deleted.
That is harmless — the row is a fresh capture of live state — but it means retention trims history, not the present.

## Default-model notices

The bell also lists the Agents on the Model Router whose saved default stops or moves a run nobody picks for ([harness configuration](harness-config.md)): the Agent holds no model provider to run on, the provider its model names is no longer the Agent's, so its runs take the automatic model, or the conversion of an old default runs it on another model than its setting named.
A default with no model is not listed, since its runs take the automatic model.
That state stops real work only where an Agent runs unattended, so one with no enabled Schedule and no bound Slack or Telegram Channel is not listed for it: nothing of its own fails yet.
[Outage alerts](provider-status.md#outage-alerts) use the same rule for an Agent that runs unattended.
A Slack Channel and a Telegram chat are stored apart, each where its own binding flow writes it, so the reader asks both stores for the Agents they hold rather than one for both.
The conversion's note is not a run that fails, and it is shown whatever the Agent runs.
An Agent on an older runtime runs a default with no model on its harness's own model, so it gets no notice.
They are computed on every read from the Agent's saved default, its granted providers, the conversion's note and what it runs unattended, so a sleeping Agent is never woken for them and setting a default clears the notice with no write of its own.
A pending default, one still being converted, says nothing.
The same notice puts a line under the chat's model control, a count in the banner on Home, and "Won't run" on the Agent's schedules that name no model.
Only the bell's card can be dismissed, per Agent and state; the others show every notice that stops runs, and a changed default is shown in the bell alone.
A dismissal is dropped once its notice no longer holds, so the same state coming back later is shown again, and an Agent's dismissals go with it.
Saving a default or converting one sends the owner the attention and harness-config hints, so open tabs re-read both the notice and the default.
Any change that decides whether a notice holds reaches the owner's open tabs, not only the tab that made it: a Schedule change sends the schedules hint, and a Slack or Telegram binding added or removed — in the UI, in Slack, or in Telegram — sends the attention hint.
An Agent's providers refresh the list in the tab that changed them.

## Outage alerts

The bell also lists the owner's [outage alerts](provider-status.md#outage-alerts): a provider outage that failed their unattended work, with each Agent, what failed, and a way to switch its provider.
An owner sees it only after their unattended work failed, so an outage that touched none of their work shows no card.
It counts in the panel's badge like an approval, so it reaches an owner who never linked Slack.
An alert shows while the owner is told about it, and for seven days after the provider works again.
A dismissal is per owner and on the server, and names the provider's template, the outage's start time and whether it recovered: it holds on every device, and a new outage or the recovery shows the card again.
A dismissal is dropped once its alert is gone.
The banner on Home does not count an outage alert, because the provider status banner already names a live outage on every page but the chat.
A new or recovered alert reaches open tabs through the attention hint.

## Sub-agent questions

The bell also lists the questions the owner's sub-agents [wait on](invocations.md#asking-the-owner), as one card per Agent they work for, which counts once: who asks, the question, and the time it waits until.
The card does not take an answer; a dismissal hides it from the bell alone, while the question still waits in its chat, and a later question of the same sub-agent is told again.
Each question opens the chat of that Agent, in the Session that started the sub-agent, whose input takes the answer.
That Session shows as waiting in the sidebar's Sessions, like one with an approval.
A question asked or answered reaches open tabs through the attention hint.
The bell still lists a question whose card also went to Slack, and an answer on that card clears it like an answer in the chat.

## Cost review offer

The bell offers the owner a cost review of the Agents that run on their own and spend enough to be worth a look, as one card for all of them.
An Agent is offered when it is at least seven days old, its own scheduled or channel Sessions spent on at least three of the last seven days, and its Metered Spend over those days reached a paid-dollar floor or a Bobcoin floor (Helm `apiServer.costReview`, $25 and 20 Bobcoins by default).
Dollars and Bobcoins are never added up, and subscription and free providers count toward neither, so an Agent that costs its owner nothing is never offered.
Sub-agents a session spawned are never offered, and neither is an Agent whose runtime does not claim the `costReview` capability, which marks an image that ships the `agent-cost-review` skill.
The offer is computed on read from the spend ledger and the session directory, so a sleeping Agent is never woken for it.

The owner's answer is stored per Agent: an accepted review never comes back, and Later hides the Agent's offer for 30 days, after which it returns if the Agent still qualifies.
Only the owner sees the card and may answer it; editors see nothing.
Accepting starts nothing unless the Agent may spend today: a spend limit or the ceiling refuses it, and so does an Agent with no model provider to run on.
An accepted review is a regular chat Session on the Agent's chat default, opened on the same rail as a kit's onboarding Session but marked with the `cost-review` purpose instead: it is titled "Cost review", its first turn shows as a collapsed request from the platform, and the UI opens it once it appears.
That first turn runs like a scheduled one, without anyone watching, because the owner already asked for it: a review accepted and then left behind still runs and shows as unread.
That first turn names the skill, which holds the procedure; the review recommends and changes nothing.
Later, and the card's dismiss for all its Agents at once, tells the owner when the offer returns and that they can ask the Agent for a review in its chat any time, which the skill covers on its own.
Both answers are recorded in the activity log.

## Security check alert

The bell tells the owner what their assistant's [security check](assistant.md#the-security-check) found, as one card: a short title for each problem, and when the check ran.
The card is the last report the assistant made, and only while that report names a problem: a report with none takes the card away.
It is read from the owner's one record, so a sleeping Agent is never woken for it, and it is shown only to a person the feature is on for.
The card counts in the panel's badge like an approval.

It opens the Session of the check's latest run, where the assistant already described each problem and offers to fix it, so nothing runs again and no finding is copied into a new chat.
That Session is the newest one the check's Schedule opened before the report, so a later run that has not reported yet is not taken for it; when the session list no longer holds one, the card opens the assistant's chat instead.
Nothing is fixed from the card.

A dismissal names one report by its time, per owner and on the server, so it hides that card on every device and the next check's report is told again.
An update of the same report after a fix keeps that time, so it stays dismissed.
A dismissal is dropped once its report is gone.
A new report reaches open tabs through the attention hint.

## Seen, unread, and dismissed

Unread is derived, never stored as a flag: a session is unread when its activity is newer than the point it was last seen.
Both are watermarks, so they compose without a write for every card rendered, and nothing has to be marked read as a side effect of looking at a list.

The seen watermark is the Agent's.
The agent-runtime stamps it while a viewer is attached to a session — machine-driven channels do not count as viewers — and the watcher snapshots it into the record so a sleeping Agent can still answer.
Dismissal is the user's own watermark, stored per user against the item: dismissing hides an approval from the bell without resolving it, without marking anything read, and without touching running work.
The sidebar lists Sessions as they are and reads no dismissals.

Read state is **per session, not per person**, and it is the owner's.
An [Agent Editor](agent-editors.md) using a Shared Agent's session is a viewer that never stamps it seen, so an editor reading a session leaves it unread for the owner.
An editor gets no Home feed items or unread marks for a Shared Agent.
The dismissal watermarks are already keyed per user, so per-person read state would need no migration for that half.

The browser tab's title carries a "● " while the tab is in the background and something arrived after it went there: a Session that is now unread, a Session that came back from working, or an approval that started waiting.
The working case is what the rule above leaves open: a viewer attached to a chat stamps its Session seen as the turn ends, so a user who prompts and switches tabs would otherwise see no mark.
A Session that was already unread when the tab went to the background stays quiet, and showing the tab clears the mark.

## Terminal sessions

A terminal session admits one viewer at a time, which makes its presence unambiguous in a way a chat session's is not: either a client is attached to the pseudo-terminal or none is.
Seen is stamped while a viewer is attached and again when one leaves; activity is stamped for output produced while nobody is attached.
That pairing is what lets a terminal session be unread at all.

The subtlety is that not all output means work happened.
A viewer leaving causes a last resize, and the shell repaints in response; the idle reaper later kills the terminal, and the harness prints as it shuts down.
Both produce bytes after the last viewer is gone, and counting either one would mark the session unread every time a user closed it and again five minutes later.
Output during teardown — a short settle window after a viewer detaches, and the whole of a terminal being reaped — is therefore counted as neither activity nor liveness.

## Pinned sessions

A user can pin a Session to keep it in reach, whatever else runs on its Agent.
The api-server keeps the pins per user, so they follow the user to every browser.
A pin is only the pair of Agent and Session: it never decides that the Session exists, and a pin whose Session is gone shows nothing.
The pin list comes back joined with the user's own row in the record, the row the sidebar shows for any Session, so a pinned row needs no call to a sleeping Agent.
A pin on a Shared Agent has no such row, because the record files nothing for an Agent Editor.
Pinning needs the user to own the Agent, or to hold its `sessions` permission as an Agent Editor.
The watcher drops the pins of a Session it sees gone, and an Agent's delete drops its pins through the cleanup list.

In the sidebar, pinned Sessions show in a **Pinned** section above the Sessions section, in both views, and never again in the Sessions list below.
All agents shows every pin the record holds a row for; an agent view shows that Agent's pins, from its own list when the record holds none, as on a Shared Agent.
Pinned is ordered by last activity, newest first, as Sessions is; the filter never hides a pin, there is no View more, and the section is hidden while it has no row.
A pinned row looks and acts like any other Session row; its menu offers Unpin session where others offer Pin session, and a pin or an unpin shows at once.
In All agents, a row's pull request badges come from its Agent's own list, and only while that Agent is awake: the Agent is asked for its first page, and once more for each row that page does not hold.
A sleeping Agent is never asked, so its rows show no badges until it wakes.

## Lifetime

Rows are agent-scoped and follow their Agent: an API delete removes them through the same declared cleanup list every other agent-scoped record kind uses, and the periodic orphan sweep backstops it (see [persistence](persistence.md#lifetime)).
Rows older than 90 days are trimmed by a periodic job, so the feed's cost tracks recent activity rather than an Agent's whole history.
The job keeps the row of a pinned Session, so a pin stays readable however long its Session is quiet.
A dismissal of an approval is the one per-user row with no record of its own to follow — an approval is not agent-scoped state the feed owns — so the same job trims it by age instead.
The owner is stored as a real Keycloak sub, not a pseudonymized one — the feed has to name a person's own sessions back to them, which a hash cannot do.

## Limits

The producer is a single lease-elected holder, so its ceiling is the number of concurrently **awake** Agents, not the number of Agents.
Hibernation means that is far below the install's size, and the watch is idle for an idle Agent.
Two escape hatches exist if that ceiling is ever reached, and neither has been needed:

- **Widen the Agent's existing session-directory report into a push.** Cost would then track events rather than awake Agents.
  It requires a fleet-wide agent image first, because a hibernated Agent on an older image contributes nothing until it is updated.
- **Shard the lease**, so each row still has exactly one writer while the Agents are divided across holders.
  This preserves the single-writer property the no-op guard depends on.

The order matters: sharding is the mechanical fix and stays within the current design, while the push changes what the Agent is responsible for.
