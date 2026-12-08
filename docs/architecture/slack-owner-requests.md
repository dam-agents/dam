# Owner requests in Slack

Last verified: 2026-12-08

When an agent asks for something nobody has allowed yet, its owner can answer in Slack, where the request was made.
A held request reaches the owner as a row of a **card** in their direct message with the app.
The person waiting in the thread sees one line with a "Don't wait" button.
This page owns how the gates of [HITL ext_authz](security-and-credentials.md#the-egress-gate) choose between holding and refusing a request, and how a held request reaches its owner.

## How it works

### Rollout

Owner requests in Slack are an [experimental feature](features.md), off by default.
An owner turns them on and off with `/dam approvals on` or `off`, or the switch under Settings › Experimental features, within the chart's mode for the feature.
Without the feature, an owner gets no card and no hold on a Slack turn.

### Addressed Slack turns

An **addressed Slack turn** is one a person started and that shows the working status: a mention, a DM, a whisper, or the nudge after one of those.
There a person waits in the thread and can end the wait.
A mention is addressed also on an ambient binding.
Ambient rounds, owned threads, and bot or app turns are not addressed, so their requests are refused ([channel-turns](channel-turns.md)).

### The shared decision

The network gate, the web-search gate and the MCP tool-call hold all call one decision, after the agent's own rules.
It gives each request a verdict, hold or refuse, and a **route**, which says how the request reaches its owner:

1. A web search of a scheduled session is refused, route `background`.
2. While an addressed Slack turn is open and the owner can get cards, the request is held, route `turn`.
3. While a turn whose person pressed "Don't wait" is open and the owner can get cards, it is refused, route `background`.
   So a retry does not wait again.
4. While a channel turn with nobody attached is open, it is refused, route `background`.
5. Otherwise it is held, route `background`.

A refused request still files its approval for the owner, and later retries join it.
The gate cannot tell which session sent a network request, so while an addressed turn runs, the agent's scheduled requests get the `turn` route too.

**The owner can get cards** when they have the feature on and a Slack identity link that answers approvals, in a workspace with an active install.
A sign-in link always answers; an email link only in the trusted workspace it names, because Slack proved nothing about it ([slack](slack.md#the-dm-bridge)).
An email link that names no workspace answers nothing.
An operator who drops a workspace restarts the api-server.
With the new configuration its email links cannot answer, and at boot the leader redacts the open cards in those email-paired DMs to one line; their approvals stay pending.
The route on the approval only ever rises, from `background` to `turn`, and a rise restarts its hold window.

### How long a request waits

A hold ends when the owner answers, the client gives up, "Don't wait" ends it, or the approval expires.
The client often decides first, so nothing the owner or the thread reads promises a time.

### Cards

A `turn` request reaches its owner at once, because a person waits in the thread.
A `background` request gets a row only after a short wait, and only while the owner is not active in the web UI.
So an owner working in the app gets no Slack ping.

Each agent has at most one open **turn card** and one open **background card** per workspace.
A held MCP tool call outside a turn gets a **call card** of its own, so it never waits behind blocked hosts.
A turn card goes only to the workspace of the open addressed turn, so a request never reaches another workspace.
Other cards go to every workspace where the owner can get cards.

A row shows what the request is and offers the web's verdicts in Slack's words: allow once, deny, and the rule buttons.
A background card groups network requests by host and source, where a source is the agent, one sub-agent or one Environment.
A row nobody waits on any more becomes a **rule row**, which offers only the rule buttons.
The app's own posts never start turns, so an Agent bound to the owner's DM never reads or answers a card.

### Sub-agent questions and launch rules

A sub-agent's [question](invocations.md#asking-the-owner) gets a **question card** of its own, with its options, a text field and its default.
The answer goes through the same delegation control as an answer in the Driver's chat, so the first answer counts.
A network rule a Driver set at a sub-agent's launch, which holds the sub-agent until the owner answers, is a row of the Driver's background card.

A harness's permission prompt becomes a row of a turn or background card ([slack-harness-prompts](slack-harness-prompts.md)).

### The thread line

While an addressed turn waits on a request, the app posts one line in its thread with a "Don't wait" button.
The line says the agent asked its owner, by display name and without a mention, to approve a step.
A thread holds the requests that came while its turn was open, since any open turn may have sent them; its line follows only those.
Once nobody waits, the line says that the agent went on without the step; once every request of the thread settled, it says how they ended.

"Don't wait" ends the turn's waits at once and lets the agent go on without the step.
Only the person who started the turn, a person whose message joined it, or the agent's owner may press it.
A released request was not denied: its approval stays pending for the owner.
Network and MCP requests carry no session, so a press also ends the waits of the agent's other addressed threads.

### Answering in Slack

Only the owner answers in Slack: a click counts only when the clicking Slack user's link resolves to the owner and answers approvals in the workspace it came from.
An email link answers only in the workspace it names, so a card's button counts only where the card was posted.
A refused click says why.
Editors answer in the web, and their answer shows on the card.
A click goes through the same approvals service as the web, so the first answer counts wherever it comes from.
A button answers exactly the requests the card showed when it was drawn.
The verdict records the owner as the decider, and its audit line names the Slack user and workspace that clicked.

A card stays a true view of its requests to the end, whoever answers and wherever.
A settled row shows its outcome instead of its details, so arguments and query strings leave Slack.
When a request is allowed after the agent went on without it, the app replies in each thread that holds it, because Slack sends no notice for an edit.
The reply mentions the people who asked there, except the owner, and asks them to mention the agent again; with nobody to mention, there is none.
An allow once says by when, because it lasts for the hold window.
It shows nothing of the request and promises nothing, because a new try that differs waits again.
The app never retries automatically.
Stop suppresses late replies until the request recurs.
A request of a sub-agent or an Environment gets none, because a new try in the thread does not send it.
Each click posts at most one reply per thread.
A sweep on the channels leader repairs what a lost event missed, and closes cards that nothing waits on.
Deleting an agent closes its cards; `/dam logout` closes the owner's cards in that workspace.

### The approvals list

Cards are a push, and not every request gets one, so `/dam approvals` is the pull.
It answers the caller alone, in any conversation, with every request that waits for them as an owner, the same set as the web's approvals list.
It works for every owner whose link answers approvals: a sign-in link with or without the feature, an email link only with it.
An entry carries its buttons.

## Guarantees

- A request is held only where someone can answer it; otherwise it is refused and filed for the owner.
- A lost attendance read degrades to a hold, never to a silent denial.
- Only the owner answers in Slack, and only from a link that answers approvals.
- A Slack answer and a web answer go through one approvals service; the first counts.
- A turn card goes only to the workspace of the turn that asked.
- The thread line and the reply after a late allow never show a host, path or command.
- "Don't wait" never denies a request; it stays pending for the owner.
- A card never shows agent-written text as markup, and an Agent never reads a card as a turn.

## Related

- [security-and-credentials](security-and-credentials.md#the-egress-gate): the gates that hold a request.
- [tool-approval](tool-approval.md): the approvals an owner answers in the web.
- [channel-turns](channel-turns.md): addressed turns and permission prompts on a relayed turn.
- [slack](slack.md): identity links, the DM Bridge and the Slack commands.
- [slack-harness-prompts](slack-harness-prompts.md): the prompts a harness asks through a card.
