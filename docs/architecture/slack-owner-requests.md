# Owner requests in Slack

Last verified: 2026-12-01

When an agent needs its owner's decision on a request nobody has allowed, the owner should be able to answer where the request was made.
This page owns how the three gates of [HITL ext_authz](security-and-credentials.md#hitl-ext_authz) decide between holding and refusing a request, how a held request reaches its owner, and how long it waits.

## Rollout

Owner requests in Slack are an [experimental feature](features.md), off by default.
An owner turns them on with `/dam approvals on` or with the switch under Settings › Experimental features, and off with `/dam approvals off`; both write the owner's own switch.
The chart's mode for the feature decides as for every feature:

| Mode   | Owner's switch   | Result                                                                                                             |
| ------ | ---------------- | ------------------------------------------------------------------------------------------------------------------ |
| `off`  | any              | the behavior from before the feature for everyone; no sweep; `/dam approvals` is no command, as before the feature |
| `user` | on               | the feature as this page describes it                                                                              |
| `user` | off or never set | the behavior from before the feature for this owner                                                                |
| `on`   | any              | the feature for every owner; the switch is hidden, and `/dam approvals off` says that the operator turned it on    |

The behavior from before the feature is all of it: no card, no hold on a Slack turn, the agent's text that does not mention Slack, the runtime's own ten-minute wait for a prompt nobody watches, and the earlier rule for an approve once.
The mode `on` takes the switch away from every owner, so it is not the way to release the feature to everyone while each owner can still turn it off.
A change of the switch reaches the gates and the cards at the next request.
A running agent keeps its prompt wait until it next starts or wakes, because the runtime reads the wait only then ([runtime delivery](runtime-delivery.md)).

## Addressed Slack turns

An **addressed Slack turn** is a turn that a person's message started and that shows the working status: a mention, a message in a DM, a whisper thread in a DM, or the nudge after an undelivered reply to such a turn.
There, a person can end the wait with the "Don't wait" button on the thread's line, in every workspace, whether or not Slack shows its own Stop.
Ambient rounds, replies in an agent's own thread, a whisper sent with its message, and turns that a bot, an app or an agent started are not addressed: nobody there can end a wait, so their requests keep the refusal of [channel turns](channel-turns.md).

Turn attendance counts three things per agent, across api-server replicas: every open channel turn with its kind (Slack, Telegram or an artifact's viewer), the addressed Slack turns, and the Slack turns whose person pressed "Don't wait".
A press moves its turn from the addressed count to the released count, and the move is confirmed before the release goes out, so the agent's next request already finds the turn released.

## The shared decision

The network gate, the web-search gate and the MCP tool-call hold call one decision, after the agent's own rules and the sub-agent refusal.
It gives each request a verdict (hold or refuse) and a **route**, which says how the request reaches its owner:

1. a web search of a scheduled session → refuse, route `background`, as before this feature, also while a Slack turn of the agent is open, because the search names its own session;
2. an addressed Slack turn is open and the owner can get cards → hold, route `turn`;
3. a released Slack turn is open and the owner can get cards → refuse, route `background`, also while someone has the agent open, so a retry after "Don't wait" does not wait again; for any other owner a press changes nothing;
4. a channel turn is open and nobody is attached → refuse, route `background`;
5. otherwise → hold, route `background`.

A channel turn with nobody attached refuses because nobody there can answer: the owner may be absent, and the conversation's other members are not the owner.
A refused request still files its approval for the owner, and records where it was refused, a kind of conversation or a scheduled run; retries join that one approval, and no in-session prompt goes out, because the clients that would read it are absent.
A request that the decision holds and that joins such an approval drops the refusal in the same update as any raise, so the approval waits again and its row is no rule row any more.
The attendance reads cover every api-server replica and fail toward attended, so losing them degrades to an ordinary hold rather than a silent denial.
An agent whose rules allow everything never reaches the decision, because nothing it requests is unmatched.
The gate cannot tell which session sent a network or MCP request, so while an addressed Slack turn runs, a schedule's request of the same agent also gets the `turn` route.

**The owner can get cards** when the owner has the feature on ([rollout](#rollout)) and a Slack identity link that a sign-in made, in a workspace whose install is on record with an active credential; otherwise every request behaves as before this feature.
A link that an email pairing of the [DM Bridge](slack-dm-bridge.md) made does not count, because nothing on the Slack side proved it, so its owner runs the login command once.
A link that names no workspace counts only while exactly one install is active, because only then can a card find its workspace.
The gate reads this for any workspace, because it does not know the turn's workspace; the turn's instructions read it for the turn's workspace, and a turn request whose owner has no such link there is refused when its card is placed ([cards](#cards)).

## Route, raise and expiry

The route is stored on the approval and never lowered.
A `turn` request that joins a waiting `background` approval raises it to `turn` and moves its expiry to a full hold window from the join, and the raise is announced as an event.
A hold waits until its approval's expiry; when the expiry moved, the wait follows it, and an approval expires only once its expiry has passed.

## How long a request waits

A hold ends when the owner answers, when its client goes away (the gateway cancels the check, for Stop as for a tool that gives up), when a "Don't wait" release ends it, or when the approval expires.
In most cases the client decides first: an agent's fetch tool gives up after about a minute, a shell command after a few, and the egress gateway itself can end a quiet request sooner.
So nothing the owner or the person who asked reads promises a time.

Each routed approval counts the waits that still listen for its answer, with a lease per wait so a replica that dies drops out.
When the count leaves zero, or returns to zero without a verdict, an event says whether anyone waits; a verdict or an expiry is announced as resolved instead.

## Don't wait

A release is a message on the agent's release channel with the time its turn began and the turn's sessions.
The release is also kept in Redis for a hold window, and each wait reads the kept releases once it subscribed and at each 15-second poll, so a wait that subscribed late or lost the message ends too.
A kept release counts only for a wait whose hold was decided before the release was kept, so it never ends a later wait, such as one of another thread or of a person who wrote again.
It ends every `turn` wait of the agent that began after the turn did; a web search that names a session is released only when the turn ran on it.
Network and MCP requests carry no session, so a press in one thread also ends the current waits of another addressed thread of the same agent.
It can also end a waiting network or MCP request of another run of the agent, such as a schedule's, that started after the turn; that request stays open for the owner, and a retry joins it.
A released request was not denied: each gate answers it with a neutral refusal that says the wait was ended in Slack, and its approval stays pending for the owner until it expires.

## Approve once

An approve once lets every request that waits on the approval through.
For network and web search, every such request marks the approval used; when nobody waits, the next identical request within a hold window of the answer uses it, once.
An MCP approve once serves exactly one call, as before.
For an owner who does not have the feature on, an approve once keeps the rule from before this feature: it lets through the requests that wait on it, and only a tool call sent again before its approval expires can use it later.

## What the agent reads

On an addressed Slack turn of an owner who can get cards in the turn's workspace, the turn's instructions say that such a request goes to the owner in Slack and waits while the tool waits, and that a request that ends without an answer was not denied: the agent finishes without the step and tells the person who asked that the thread will say when the owner allows it.
For an owner who has the feature on but no such link in the turn's workspace, the agent also says that the owner can answer such requests from Slack after running the login command in this workspace.
For an owner who does not have the feature on, the agent reads the text from before this feature, which does not mention Slack.
Where the owner can get cards, the instructions also say that a tool call the harness asks about waits for the owner's answer in Slack, and that its refusal after "Don't wait" means that the person who asked went on without it.

## Cards

A routed request reaches its owner as a row of a **card** in the owner's direct message with the app, at once for a `turn` request and after a minute for a `background` one ([when background cards go out](#when-background-cards-go-out)); the card comes from the app with no agent persona, like the platform's other notices.
A turn card goes only to the workspace of the agent's open addressed turn, so what a request carries never reaches another workspace, maybe another company's; with addressed turns open in two workspaces it goes to both, because the gate cannot tell which turn asked.
Background, call and question cards go to every workspace where the owner can get cards.
Each agent has at most one open **turn card** for its `turn` requests and one open **background card** for the rest, per workspace; a raise moves a request from its background card or call card in the turn's workspace to the turn card, and a call card that it empties closes.
A request of a scoped sub-agent goes on the cards of the agent it surfaces on, whose addressed turns gave it its route, so during that agent's addressed Slack turn it is a row of that agent's turn card.
A turn card names the threads it holds requests from, grouped by the person who started them, because it cannot tell which thread or run sent which request: a schedule or another chat of the agent can send one too.
Its title says that the agent waits in Slack while a row waits, and that the agent asked in Slack once none does.
Rows that still wait come first, at most ten, then a count with "Open in app"; a row of a gateway hold that nobody waits for any more says that the answer counts for the next try.
On a turn card, a row says who waits instead of its expiry: the person who started the card's one thread, or a person in one of its threads.
Once nobody waits, it says that the agent went on without the step, or, in a card's one thread where the person pressed "Don't wait", that the person chose not to wait, and until when an answer counts for the next try.
A harness prompt row there keeps its deadline and says who waits too.
Any other request waits as long as it is pending.
Agent-written text never reaches Slack as markup, its bidirectional and zero-width characters show as their code points, and host, Connection and agent names come from the platform's own records.
When a cut hides part of a path, a query or a reach, the row says once that part of the request is cut and that the app shows all of it.

Placing runs on the channels leader, one owner at a time, so requests that arrive together join one card.
It reads the request again under the owner's lock, so a request that settled meanwhile gets no card, and a `background` placement of a request that a raise moved to a turn card is dropped.
The card is recorded before it is posted, so a post that failed can be posted later.
A join from a thread the turn card does not name yet, or a background row that starts to wait, posts the card again when the old post is more than five minutes old, so Slack notifies the owner once more; any other join edits the card silently.
A turn request whose owner has no sign-in link in the turn's workspace, and that no open card holds yet, is denied at once, and no thread line goes out.
When no workspace of the owner can post the turn card for a lasting reason, such as a missing scope or a direct message that cannot open, the platform denies the card's waiting requests at once too, so no thread waits for a card that never comes.
While one workspace shows the card, or can still show it after a passing error, the requests keep waiting.
Every card post carries message metadata that marks it as a card: history reads drop such posts, and the app's own posts are never turns, so an agent bound to the owner's direct message never reads or answers a card.

## When background cards go out

A `turn` request gets its row at once, because a person waits in the thread.
A `background` request gets its row only when it still waits after 60 seconds and its owner is not active in the web UI: the sweep places it, so the row arrives one to one and a half minutes after the request, or at the first sweep after the owner stops using the web UI, while the request still waits.
This keeps an owner who works in the web UI from a Slack ping for a request they will answer there.

The server cannot tell who looks at an agent, because presence names the agent only, and a stale tab, an SSH session or an editor's browser write it too.
So the web UI tells the server about its own user: while its tab is visible and the keyboard, the mouse or touch was used in the last two minutes, it calls a mutation every 60 seconds that sets a per-owner Redis key with a 120-second life.
Only the main app does this, where the owner's requests show; a standalone page, such as an artifact's page or the usage report, does not count.
The owner counts as active for two to four minutes after the last input, and for up to two minutes after the tab is hidden; a read that fails counts as not active.
The call sends nothing else and shows nothing, and only a browser session, never an API key, can make it.

There is no cap on cards: an agent has at most one open background card, whose rows group by host, and each call card or question card needs its own answer.
When an agent was blocked on ten or more different hosts today, counted from its card rows, its background card says so, says that a rule for each host will not stop it, and links to the agent's network settings; it never suggests a rule for every host.

## Sub-agent questions and launch rules

A sub-agent's [question](invocations.md#asking-the-owner) gets a **question card** of its own, keyed to the asking run, under the timing of a `background` request: a minute after the question, while the owner is not active in the web UI, or at the first sweep after they stop.
It works like Claude's question UI: who asks under which Driver, the question, the options as a radio list with "Other", a text field, "Send answer", and until when it waits and which default the sub-agent takes then.
An option longer than Slack shows is cut on the card, and its index travels with it, so the answer is the full option.
A pick answers with that option, and "Other" or no pick with the text written; with neither, the owner gets a private hint and nothing changes.
The answer goes through the same delegation control as an answer in the Driver's chat, run as the owner, so each answer reaches its own sub-agent and the first answer counts; the Driver still has no way to answer.
When the question closes, by the owner here or in the chat, by its default at the deadline, or by a stop, the card says how and closes.

A network rule a Driver set at a one-off sub-agent's launch, which holds the sub-agent's task until the owner answers, is a row of the Driver's background card under the same timing: what the rule reaches on a line of its own, the rule in the platform's words, whether it is wider than the Driver's own rules, until when the sub-agent waits, and the web's verdicts for it.
The reach has its own line because the rule's words carry the sub-agent's name, which can be long enough to cut the host away.
Letting the Driver widen every later launch on its own stays in the app.
An agent's own rule proposal gets no row, because it holds nothing.

## Harness prompts

A harness can still stop to ask before a tool call while nobody watches its session, as Bob does before a write into `~/.bob`: in a schedule fire, a sub-agent run, or a chat that nobody has open.
The runtime reports such a prompt with the time it will wait, which is the hold window for a permission prompt ([sessions](sessions.md#prompt-delivery)), and the approval gets the `background` route and that time as its expiry.
When a viewer's client recorded the prompt first, its approval has no route, so the report gives it the route and the time then, and the next sweep places its row while the owner is not active in the web UI; an approval that has a route keeps it.
For an owner who does not have the feature on, the api-server names no wait, so the runtime keeps its ten minutes, as before this feature.
An older runtime names no time and waits ten minutes, so the approval expires then.
The runtime reports how each prompt ended, and that report expires the approval when the wait ends; the platform's own expiry sweep leaves such an approval for a day after its expiry, because the runtime starts a new wait when someone opens the session and leaves without answering.
The prompt is a row of the agent's background card under the same timing: the agent and the harness's own title of the call, the kind of session, the call's input cut at about 2,500 characters, the deadline, and one button for each option the harness offered (Allow once, Always allow, Deny, Always deny).
A click answers through the approvals service, as a verdict in Home does, and the harness gets the option clicked.

On an addressed Slack turn of an owner who can get cards in the turn's workspace, the Slack relay holds a prompt instead of refusing it.
The prompt becomes a `turn` request under the id the runtime reports it by, so it is a row of the agent's turn card at once, the thread gets its line, and the runtime's report of the end settles the same request.
When a web viewer's client recorded the prompt first with no route, the relay gives that approval the `turn` route and the hold window, and announces it as a raise.
It waits the hold window: the owner's click answers the harness with the option clicked, and at the end of the window the request expires and the harness gets its reject option, or a cancel where it offered none.
Stop ends the wait and cancels the call, and the row says that the turn was stopped.
When the relay's connection to the runtime closes and nobody stopped the turn, the relay stops waiting but the request stays: the runtime keeps the prompt in its own wait for a prompt nobody watches, so the owner's click still reaches the harness.
"Don't wait" ends the waits of that turn's Session and refuses the call at once, and the row says that the person who asked went on without it: the harness takes one answer per prompt, so a later answer could not reach it.
"Allow all once" and "Deny all" never cover a prompt row.
A prompt about the platform's own tools is still allowed once with no row, and a prompt of any other channel turn, after "Don't wait", or of an owner who cannot get cards there, is refused at once with no row ([channel turns](channel-turns.md)).
Claude Code names the tool of a prompt with its canonical name, which that allow-once reads; Bob sends only a title and the input, and its protected calls offer only allow once and reject.

## The thread line

While an addressed Slack turn waits on a request, the app posts one line in its thread: the agent asked its owner, by display name and without a mention, to approve a step, with a "Don't wait" button.
It gives no time, and names no host, path or command.
When nobody waits on the agent's `turn` requests any more and one is still pending, the line says that the agent went on without the step and until when the owner can still approve it; a request that waits again turns it back.
Each thread's line follows its own turn: once the turn ended or its person pressed "Don't wait", the line never says that the agent asked, but that the agent went on without the step while a request of the card is pending, and it changes as soon as the turn ends or the person presses.
Once every request of the card has settled, the line says how they ended: that the owner allowed the step, that the owner denied it and the agent went on without it, that no answer came (the requests expired, "Don't wait" ended them, or the platform refused them), or that the owner answered some steps and the agent went on without the rest.
It names the owner only when the owner gave every answer; when an editor answered in the web, it says that the step was allowed or denied, or that some steps were answered.
A stopped turn and a deleted agent keep "The wait ended.".
When a sealed turn card makes the turn's next request open a new card, the new card takes over the turn's line, so the line asks again while the new request waits.
An owner who sent the turn also gets a private note with a link to the card, and again with a link to the new card after a take-over; in the owner's own direct message with the app, no line goes out.
A turn keeps one line for its whole life: a message written after "Don't wait" joins the same turn, and its line asks again while its request waits.
A line is recorded only once it is posted, so a post that failed is tried again at the next placement.
When an api-server becomes the channels leader, it draws the lines of every open turn card again; it runs no turn yet, so each line moves to its closed state.

Only the person who started the turn, a person whose message joined it, or the agent's owner may press "Don't wait", as with Stop; anyone else gets a private note.
A press where no turn runs any more, as after the turn ended or another api-server took over Slack, gets a private note that the turn is no longer running, and the thread's line is drawn again.
A press first takes the turn out of the addressed count, so its later requests are refused at once, then sends the release.

## Answering in Slack

Only the owner answers in Slack: a click counts only when the clicking Slack user's identity link resolves to the request's owner and a sign-in made it.
An owner whose link there came from an email pairing gets a note to run the login command once, and anyone else a private note that only the owner can answer.
Editors answer in the web, and their answer shows on the card.
A click goes through the same approvals service as an answer in the web, run as the owner, so the first answer counts wherever it comes from; a click on a request that is already settled gets "Already answered", and a click whose answer fails gets a note to try again.
A card button's value carries a short key, and each drawing of the card stores the requests of every key, so a click answers exactly the requests the card showed and a value stays within Slack's 2,000 characters.
A button of an earlier drawing whose requests the card no longer shows gets a note to use the card as it is now.
A click on a card draws its note into the card as one line that stays until the card is drawn again, because Slack may hide a private note in the owner's direct message with the app; a click in the list, or on a card that closed, gets a private note.
The [approvals list](#the-approvals-list) keys its buttons the same way, and keeps each owner's list drawings for a day, so a list on the owner's screen answers what it showed; a click on an older list asks to run the list again.
Every click redraws the cards of the requests it answered from those requests, so a card shows the real outcome even where Slack shows no private note.
The verdict records the owner as who decided, and its audit line names the Slack user and workspace that clicked.
A click never posts a message, so a direct message bound to an Agent through the DM Bridge starts no turn from it.

A held MCP tool call shows as a row of the turn card, or as a **call card** of its own when it is a `background` request, so a call never waits behind blocked hosts.
Its title is the web's when the Connection's [Template renders the tool](connections.md), such as "<agent> wants to post in #launch-team", and else names the agent, the tool and the Connection.
Under it come the message the Template reads from the arguments, as a code block cut at about 1,200 characters, the arguments as a code block cut at about 800, the target the Template named, the expiry, and Allow once and Deny.
The card shows no scheduled time, because the agent wrote it, and the notification of a call card names only the agent and the Connection.
Allow once runs exactly one call; Deny refuses it.
Once settled, the row shows its outcome instead of its buttons.

## Network and web-search rows

On a turn card, each held network request or web search is a row of its own: the request without its query string, then the query string or the search as plain text cut at about 200 characters, because a query can carry data out.
While it waits, the row offers the web's verdicts in Slack's words: Allow once, Deny, "Always allow this path" when it has a real path, "Allow whole host" and "Always deny…"; a web search offers Allow once, Deny, "Always allow web search" and "Always deny web search…".
A web search that the model provider runs also says how many more queries an allowed search may run; a search of the platform's own search tool runs one query and says nothing more.
A turn card that names one thread and shows at least two waiting network or web-search rows also offers "Allow all once" and "Deny all", which answer those rows only; an MCP call keeps waiting for its own click.

On a background card, every network request to one host from one source shares one row, and every web search of one source shares another; a source is the agent itself, one sub-agent or one Environment, because a row names one source and its rule buttons write rules for all of its requests.
A row shows "Blocked on <host>", its paths with their query strings while they wait, each line cut at about 500 characters, the waiting ones first (up to five, then how many more), how many times the agent was blocked there today, and the expiry of the newest waiting request.
Allow once and Deny answer the waiting requests whose paths the row lists; a waiting request past them keeps waiting and moves up when the row is drawn again.

A row whose request expired, or that the gate refused at once, is a **rule row**: it offers only the rule buttons, because nobody waits on it, and a refused row says where it was refused, such as "Refused at once in a Slack channel" or "Refused at once in a scheduled run".
A rule verdict writes the same rule as the web, also on an expired request.
"Always deny…" writes the web's deny rule for each path of the row, and Slack asks to confirm it first; so does a rule that restarts the agent's network access, which the card checks against the agent's current rules when it is drawn.
A rule that clashes with an existing rule of the opposite verdict changes nothing, and the owner is sent to the app.

"Dismiss" denies the row's waiting requests once, shows "Dismissed for 7 days", and for seven days no background row goes out for that agent and host; its blocks still show on Home.
A Slack-turn request still gets its row, because a person waits on it.

## Card lifecycle

A card stays a true view of its requests to the end, whoever answers them and wherever.
Every settle of a routed request, from a verdict in the web, a click in Slack, an expiry or the refusal of an unreachable card, carries its route, and the channels leader settles the request's items on every card that holds them, under the owner's lock.
A click settles its own items first, as answered "by you"; any other settle reads "in the app by <name>", with the decider's display name, or "you" for the owner; an item already settled is left alone, so the two paths never edit a card twice.
A settled row shows its outcome line instead of its details: the arguments, the message and the query string leave Slack.
An expired network or web-search row becomes a rule row and keeps its rule buttons.

When the owner allows a request that nobody waited for any more, the app posts one reply in each thread whose line says that the agent went on without the step, because Slack sends no notice for an edit: it mentions the people whose messages the turn carried and says when to ask again, the decision time plus the hold window for an approve once.
An allow while a request still waits, a deny and an expiry post no reply.
Each settled item writes one `owner_request.card_settled` log line: how and where it settled, whether its thread still waited or pressed "Don't wait", and the delay since the post, never the request's content.

A turn card with no waiting row is sealed: it takes no new rows, so the next Slack-turn request opens a new card.
It closes at once when none of its rows offers a rule, else 24 hours after its last change; a call card closes once its call settled, and a background card closes when nothing on it waits and its last change is 24 hours old.
A change is a row that joins, leaves or settles; a redraw, a repost or a change of a thread's line does not count, so a card that keeps being redrawn still closes.
An owner linked in several workspaces has a background, call or question card in each, and every settle edits all of them.
`/dam logout` closes the owner's cards in that workspace with "Slack was unlinked: answer in the app"; their requests stay pending on Home.
Deleting an agent first edits each of its open cards that has a post, once and in every workspace: the card says that the agent was deleted and that nothing waits there any more, and it has no buttons.
The line in each thread of a turn card then says that the wait ended.
The edit reads no request and names the agent as the card last drew it, so it works after the agent's approvals are gone; a failed edit is logged and does not stop the deletion.
Then the platform deletes the agent's cards and dismissals, with its approvals.

A sweep on the channels leader every 30 seconds repairs what a lost event or a leader change missed: it posts a card row that has no post after a minute, places a waiting routed request that no open card holds, settles items whose request settled, applies the close rules, and deletes ended dismissals.
It reads only open cards and, of the routed requests of the last hold window, those of owners who can get cards that no open card holds yet, through an index on the route, so it never scans every approval.
A harness prompt counts at any age, because its route can come long after a viewer's client recorded it, and its expiry is then at most a hold window away.
So the batch of requests it reads holds only requests that still need a card, and older requests that never get one cannot crowd out a newer one.
With the feature's mode `off`, the sweep does not run; a card that was open then still changes when its requests settle.
A Slack error leaves an item as it was, and the sweep tries it again until its card closes.

## The approvals list

Cards are a push, and not every request gets one, so `/dam approvals` is the pull: it answers the caller alone, in any conversation, with every request that waits for them as an owner, the same set as the web's approvals list, carded or not.
The list works for every owner with a link that a sign-in made, whether or not they have the feature on, and an editor sees only the agents they own.
It shows what each request sends, so a caller whose link came from an email pairing gets no list and is told to run the login command once and then the list again; a caller without a link is told to log in first.
An owner who has the feature off while its mode is `user` sees how to turn cards on at the end of the list.
The list groups the requests by agent, newest first; a network host or the web searches of one source of an agent are one entry, as on the background card.
A network, web-search, MCP tool-call, launch-rule, harness-prompt or question entry carries the buttons or the form of its card, with the arguments and the question cut shorter; any other type shows its summary and "Open in app".
The fields of each question carry its run in their ids, so the fields of one question are read apart from another's.
The list stops before Slack's limit of 50 blocks and ends with how many more requests wait in the app.
A click in the list answers through the same path as a click on a card, so it edits the request's cards too, and then draws the list again in place through the click's own response URL; when that fails, a new private list goes out.
Its notes stay private.
The command menu offers the list as "Your approvals" to an owner who has the feature on.

## Turning cards on and off

`/dam approvals on` and `/dam approvals off` write the owner's own switch of the feature, as the settings tab does, so the change is recorded like any feature change.
`on` answers with what comes, where, and how to stop it; to an account whose link came from an email pairing, it also says to run the login command once, so that cards reach the account, the list shows, and its answers count.
To such an account, `off` says that the list shows the requests once it runs the login command.
With the switch off, the owner's reach reads as off, which the [shared decision](#the-shared-decision) treats like no link: a new Slack-turn request is refused at once, and no new card or row goes out.
A card whose request still waits stays until the request ends, so a held turn keeps its card; every other open card closes with "You turned cards off: answer in the app", and the sweep closes the rest once nothing on them waits.
Each writes one log line, `owner_request.cards_off` or `owner_request.cards_on`, which gives the share of owners who turn cards off.
In the mode `on`, the command changes nothing and says so; in the mode `off`, `/dam approvals` gets the usage line, which does not name it, as before the feature.
