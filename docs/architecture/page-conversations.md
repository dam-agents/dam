# Page conversations

Last verified: 2026-12-21

An [interactive page](interactive-pages.md) can hold a conversation with the Agent that published it.
A **Page Conversation** is a Session of its own type, keyed by one page, its owner and a name.
The owner picks a chat from the page's list or starts one, types in the page and reads the reply as the Agent writes it.
The app follows the Session and passes on to the page only what a page may read.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/page-conversations-follow.dark.svg">
  <img src="../diagrams/page-conversations-follow.light.svg" alt="The page opens a conversation by name; the app asks the api-server for its Session, follows it through the chat relay, sends the page's messages as chat prompts and passes the reply on to the page, filtered">
</picture>

## How it works

### What a Page Conversation is

The platform picks it from that key, so page code never names a Session.
It never picks the chat open beside the page, nor the Session that a page's prompt opens under the same name.
The same name continues the same conversation, also after a reload.

### The list of chats

A page built from the Agent's guidance shows the list first and opens a chat the owner picks.
The list holds the conversations that hold a message, newest first, each with its name, a title and when it last changed.
The title is the start of the owner's first message.
It is never the harness's title, which can sum up a tool's output.
A new chat gets a random name from the bridge; a page names a chat itself only for a topic or a row, such as `ticket-42`.

A Page Conversation exists from its first message, which the owner's browser sends; the server never creates one.
It runs on the page's model ([interactive-pages](interactive-pages.md#a-pages-model)), and cannot be rewound or forked.
Each message tells the Agent that the owner reads its replies in the page and answers approvals in the app.

### How one opens, and who decides

1. The page opens a conversation by its name.
   The app refuses at once on a past version, in a page shown unsealed, or with the [feature](features.md) off.
2. Otherwise the `api-server` decides: it opens only for the owner of an interactive page that an Agent published, on its latest version, while the Agent is live.
   It checks the person acting, not only the account, so an Agent Editor and an Agent's own key are refused.
3. The `api-server` checks the spend limit and the page's model, wakes the Agent and answers with the conversation's Session, or how to start it.
4. The app follows that Session and gives the page the conversation.

Sealing is required because a page reads what the Agent writes, and an unsealed page can send it to any server.

The conversation's Session holds a message, and the owner is its [Session Starter](sessions.md#the-session-log), stamped by the chat relay.
When two Sessions match, the older one is the conversation, so every open answers the same one.

### What a page may read

The app follows the Session and passes each change to the page as an event ([session-loading](session-loading.md)).
Page code is untrusted, so one filter builds all the page gets, field by field.
The page reads:

- the owner's messages as typed, without the platform's or the harness's framing blocks;
- the text the Agent writes, without the thinking it wrote into that text;
- of each step, its title, kind and status;
- the messages that wait in the queue, and the conversation's state: idle, working, waiting for an approval, failed or stopped;
- of each conversation in the list, its name, its title and when it last changed.

A thought, a step's input or result, a verdict, an image, a file, an error's detail and a platform notice never reach the page.
An owner's message that still holds a framing tag after the blocks are taken out is withheld whole.
A page reads older history only before a cursor the app gave it, each cursor once.
A new document, also one replaced in place, ends every follow.

### Sending, the queue and Stop

A message from the page is an ordinary chat prompt from the owner's browser.
So the queue, steering, Send Records and the Sender work as in every chat ([sessions](sessions.md#prompt-delivery)), and the page is told whether a message queued or steered.
Two quick first messages create one Session.

Only the owner writes in a Page Conversation, because the page shows every message as the owner's, and its settings hold the tool approval.
An Agent Editor, a parent Agent or a Schedule can still reach the Session.
So the runtime takes a prompt, a steer, a queue edit or a settings change only when the chat relay stamped the owner as its Sender.
It refuses every other such frame, also one with no Sender, and the client reports it failed and never sends it again.

Stop takes no message back: once the runtime holds each message the page sent, it cancels the running reply, and the state turns stopped.

### Approvals

A Page Conversation is attended, so a step waits wherever its [tool approval](tool-approval.md) asks, as in a chat.
The page is told that the reply waits.
The app shows a notice above the page, outside its frame, that opens the Session, where the owner answers.
Page code can neither answer the approval nor show or hide the notice.
A conversation the page closes keeps its notice until the wait ends.
When the owner leaves the page, or its document changes, the notice goes, and the owner answers from Home ([home-feed](home-feed.md)).

### Where it does not work

These places refuse at once, with a reason the page can show:

- `share-link`: on the live page of a share link.
- `snapshot`: in a snapshot, as on a public link.
- `past-version`: on a version that is not the latest.
- `not-sealed`: the page is not shown sealed.
- `feature-off`: the owner does not have page conversations on.

Where chat works, a call can be refused:

- `agent-gone`: the page's Agent is disabled or deleted.
- `agent-unreachable`: the Agent does not wake or answer.
- `spend-limit`: the Agent is at a [spend limit](spend-limits.md), and is not woken.
- `profile-unavailable`: the page's model cannot run, or no model can be named yet.
- `too-many-open`: the page holds its most open conversations, counting closing ones and ones kept for an approval.
- `invalid-request`: the caller is not the owner, the page is not an Agent's interactive page, or the call is malformed.

A refusal stops only the chat, not the page's other calls.
The publish check warns the Agent to show something where chat is refused ([interactive-pages](interactive-pages.md#the-publish-check)).
The security log records each open and list, never a message's text or a chat's title ([logging](logging.md)).

## Guarantees

- A page reads only its own conversations, picked by the page, the name and the owner.
- A page never gets a step's input or result, the Agent's thinking, a verdict or a platform block of a prompt.
- A chat's title in the list comes from the owner's first message, never from the harness.
- A conversation opens only for the artifact's owner, in the app, on the latest version of a page shown sealed.
- A page never answers an approval, and its notice is outside the page's frame.
- The server never creates a Page Conversation; the owner's first message does.
- Only the owner writes in a Page Conversation: a prompt, a steer, a queue edit or a settings change from anyone else is refused.
- Closing a conversation or the page, or showing a new document, never stops a reply.
- A resume never changes a Session's type or key, so an existing chat never turns into a page's conversation.

## Known limits

- Page code holds what the Agent wrote and the titles of its steps.
  After a click, a Sealed Page can still carry what it read to another site in a new tab ([sealed-pages](sealed-pages.md#known-limits)).
- A page can send by itself, and only the Agent's spend limit stops it.
- The page draws the chat, so it can show text the Agent never wrote; the Session in the app is the record.
- Listing or reading a page's conversations wakes a sleeping Agent, because the platform keeps no copy of them.
- Viewers of a shared page and editors of a Shared Agent get no chat.
- Whoever may write in the Agent's Sessions can still stop a reply in a Page Conversation, as in any Session.
  They can also answer its approvals, take a waiting message out of its queue, or send it at once.
- The Session Starter check keeps out only a Session that another person started through the chat relay.
  Code in the Agent's machine can claim any Sender, the owner too, and so write in a Page Conversation.
- Two tabs that send a first message at once can create two Sessions; the older one wins at the next open.
  An open between a first message and the start of its turn does not find the Session yet.
- The page is not told that a message went away, as when a retry replaces it, until it opens the conversation again.
- A Stop that lands as the first reply starts can leave the state idle instead of stopped.

## Related

- [interactive-pages](interactive-pages.md): the bridge, a page's prompts, its model and the publish check.
- [sealed-pages](sealed-pages.md): what a Sealed Page may load, and what it leaves open.
- [sessions](sessions.md): prompt delivery, the queue and the Sender.
- [session-loading](session-loading.md): how a client loads a Session and catches up.
- [tool-approval](tool-approval.md): when a step asks for approval.
- [features](features.md): internal features and who reads them.
