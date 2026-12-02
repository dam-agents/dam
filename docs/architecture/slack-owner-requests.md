# Owner requests in Slack

Last verified: 2026-12-02

When an agent asks for something nobody has allowed yet, its owner can answer in Slack, where the request was made.
A held request reaches the owner as a row of a **card** in their direct message with the app.
The person waiting in the thread sees one line with a "Don't wait" button.
This page owns how the gates of [HITL ext_authz](security-and-credentials.md#the-egress-gate) choose between holding and refusing a request, and how a held request reaches its owner.

## How it works

### Rollout

Owner requests in Slack are an [experimental feature](features.md), off by default.
An owner turns them on with `/dam approvals on` or the switch under Settings › Experimental features, and off with `/dam approvals off`.
The chart's mode for the feature decides as for every feature: `off` for nobody, `user` for each owner's own switch, `on` for every owner.
Without the feature, an owner sees the behaviour from before it: no card, no hold on a Slack turn, and no mention of Slack in the agent's instructions.

### Addressed Slack turns

An **addressed Slack turn** is one a person started and that shows the working status: a mention, a DM, a whisper, or the nudge after one of those.
There a person waits in the thread and can end the wait.
Ambient rounds, owned threads, and turns a bot or an app started are not addressed: nobody there can end a wait, so their requests are refused ([channel-turns](channel-turns.md)).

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
Attendance reads cover every api-server replica and fail toward attended, so a lost read degrades to a hold, never a silent denial.
The gate cannot tell which session sent a network request, so while an addressed turn runs, the agent's scheduled requests get the `turn` route too.

**The owner can get cards** when they have the feature on and a Slack identity link made by signing in, in a workspace with an active install.
A link that the DM Bridge's email pairing made does not count, because nothing on Slack's side proved it ([slack](slack.md#the-dm-bridge)).
The route is stored on the approval and only ever raised: a `turn` request that joins a `background` approval raises it and restarts its hold window.

### How long a request waits

A hold ends when the owner answers, when the client gives up, when "Don't wait" ends it, or when the approval expires.
Most often the client decides first, because a fetch tool or a shell command gives up on its own.
So nothing the owner or the person in the thread reads promises a time.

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
Agent-written text never reaches Slack as markup, and host, Connection and agent names come from the platform's own records.
The app's own posts never start turns, so an Agent bound to the owner's DM never reads or answers a card.

### Sub-agent questions and launch rules

A sub-agent's [question](invocations.md#asking-the-owner) gets a **question card** of its own, with the options, a text field, and the default it takes at the deadline.
The answer goes through the same delegation control as an answer in the Driver's chat, so the first answer counts.
A network rule a Driver set at a sub-agent's launch, which holds the sub-agent until the owner answers, is a row of the Driver's background card.

### Harness prompts

A harness can stop to ask before a tool call while nobody watches its session.
The runtime reports such a prompt with the time it will wait, and it becomes a `background` row with one button for each option the harness offered.
On an addressed Slack turn of an owner who can get cards, the relay holds the prompt instead of refusing it, as a `turn` request.
The owner's click answers the harness with the option clicked.
At the end of the hold window the harness gets its reject option, and Stop or "Don't wait" ends the wait at once.
A prompt about the platform's own tools is still allowed once, with no row.

### The thread line

While an addressed turn waits on a request, the app posts one line in its thread with a "Don't wait" button.
The line says the agent asked its owner, by display name and without a mention, to approve a step.
It names no host, path or command, and gives no time.
Once nobody waits, the line says that the agent went on without the step; once every request settled, it says how they ended.

"Don't wait" ends the turn's waits at once and lets the agent go on without the step.
Only the person who started the turn, a person whose message joined it, or the agent's owner may press it.
A released request was not denied: its approval stays pending for the owner.
Network and MCP requests carry no session, so a press also ends the waits of the agent's other addressed threads.

### Answering in Slack

Only the owner answers in Slack: a click counts only when the clicking Slack user's link resolves to the owner and was made by signing in.
Editors answer in the web, and their answer shows on the card.
A click goes through the same approvals service as the web, so the first answer counts wherever it comes from.
A button answers exactly the requests the card showed when it was drawn.
The verdict records the owner as the decider, and its audit line names the Slack user and workspace that clicked.

A card stays a true view of its requests to the end, whoever answers and wherever.
A settled row shows its outcome instead of its details, so arguments and query strings leave Slack.
When the owner allows a request after its turn went on without it, the app replies in the thread, because Slack sends no notice for an edit.
A sweep on the channels leader repairs what a lost event missed, and closes cards that nothing waits on.
Deleting an agent closes its cards; `/dam logout` closes the owner's cards in that workspace.

### The approvals list

Cards are a push, and not every request gets one, so `/dam approvals` is the pull.
It answers the caller alone, in any conversation, with every request that waits for them as an owner, the same set as the web's approvals list.
It works for every owner whose link was made by signing in, with or without the feature, and an entry carries its card's buttons.

## Guarantees

- A request is held only where someone can answer it; otherwise it is refused and filed for the owner.
- A lost attendance read degrades to a hold, never to a silent denial.
- Only the owner answers in Slack, and only from a link made by signing in.
- A Slack answer and a web answer go through one approvals service; the first counts.
- A turn card goes only to the workspace of the turn that asked.
- The thread line never shows a host, path, command or time.
- "Don't wait" never denies a request; it stays pending for the owner.
- A card never shows agent-written text as markup, and an Agent never reads a card as a turn.

## Related

- [security-and-credentials](security-and-credentials.md#the-egress-gate): the gates that hold a request.
- [tool-approval](tool-approval.md): the approvals an owner answers in the web.
- [channel-turns](channel-turns.md): addressed turns and permission prompts on a relayed turn.
- [slack](slack.md): identity links, the DM Bridge and the Slack commands.
