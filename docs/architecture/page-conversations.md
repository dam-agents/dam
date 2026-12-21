# Page conversations

Last verified: 2026-12-21

An [interactive page](interactive-pages.md) can hold a conversation with the Agent that published it.
A **Page Conversation** is a Session that belongs to one page, its owner and a name.
The owner types in the page, reads the reply while the Agent writes it, sees each step, and can stop the reply.
The app follows the Session and passes on to the page only what a page may read.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/page-conversations-follow.dark.svg">
  <img src="../diagrams/page-conversations-follow.light.svg" alt="The page opens a conversation by name; the app asks the api-server for its Session, follows it through the chat relay, sends the page's messages as chat prompts and passes the reply on to the page, filtered">
</picture>

## How it works

### What a Page Conversation is

A Page Conversation is a Session of its own type.
The platform picks it from the page, the name and the owner, so page code never names a Session.
It is never the chat open beside the page, nor the Session of a page's prompt.
The same name continues the same conversation, also after a reload.
It cannot be rewound or forked.
Each message typed into it tells the Agent that the owner reads everything it writes from the page, and that the owner answers approvals in the app.

### The list of chats

The page the Agent builds by default shows the owner's chats as a list, as any chat app does.
The owner picks an earlier chat or starts a new one, and the page opens a chat only then.
The list holds the page's conversations that hold a message, newest first, each with its name, a title and when it last changed.

The title is the start of the owner's first message, as the Agent's runtime saved it when that message arrived.
It is never the title the harness gave the Session, because a harness title can sum up a tool's output, which a page must never read.

The bridge gives a new chat a fresh random name, so no page invents one.
A page names a chat itself only when the chat belongs to a topic or a row of the page, such as `ticket-42`.

### How one opens, and who decides

1. The page opens a conversation by its name.
   Where chat cannot work, the call is refused at once: on a share link's live page, in a snapshot and on a past version.
   It is also refused in a page shown unsealed, and while the owner has the page conversations [feature](features.md) off.
2. Otherwise the app asks the `api-server`, which decides.
   It opens only for the owner of an interactive page that an Agent published, on its latest version, while the Agent is live.
   It checks the person acting, not only the account the call runs in, so an Agent Editor and an Agent's own key are refused.
3. The `api-server` checks the Agent's spend limit and the page's model, then wakes the Agent and lists its Sessions.
   It answers with the Session that is this conversation, or, when there is none yet, with how to start it.
4. The app follows that Session, once there is one, and answers the page with the conversation as it is.

Sealing is required because a page reads what the Agent writes, and an unsealed page can send what it reads to any server.

The conversation is the Page Conversation Session whose key names this page, name and owner, and whose [Session Starter](sessions.md#the-session-log) is the owner.
When two Sessions match, the older one wins, so every open answers the same one.

### What a page may read

The app follows the Session over its own connection, as its chat does, and passes each change on to the page as an event ([session-loading](session-loading.md)).
Page code is untrusted, so one filter builds everything the page gets, field by field.
The page reads:

- the owner's messages as typed, without the platform's or the harness's framing blocks;
- the text the Agent writes, without the thinking it wrote into that text;
- of each step, its title, kind and status;
- the messages that wait in the queue, and the conversation's state: idle, working, waiting for an approval, failed or stopped;
- of each conversation in the list, its name, its title and when it last changed.

A thought, a step's input or result, a verdict, an image, a file, an error's detail and a platform notice never reach the page.
An owner's message that still holds a framing tag after the blocks are taken out is withheld whole.
A new document, also one replaced in place, ends every follow.

### Sending, the queue and Stop

A message from the page goes into the Session as an ordinary chat prompt from the owner's browser.
So the queue, steering, Send Records and the Sender stamp work as in every chat ([sessions](sessions.md#prompt-delivery)).
The page is told whether a message sent during a reply waits in the queue or goes into the running reply.
The first message creates the Session with the type, key, title and [model](interactive-pages.md#a-pages-model) that the `api-server` chose.
Two quick first messages create one Session.

Only the owner writes in a Page Conversation, because the page shows every message in it as the owner's, and its settings hold the tool approval.
An Agent Editor, a parent Agent or a Schedule can still reach the Session.
So the runtime takes a prompt, a steer, a queue edit or a settings change only when the chat relay stamped the key's owner as its Sender.
It refuses every other such frame, also one with no Sender, and the client reports the send as failed and never sends it again.

Stop takes no message back.
Once the runtime has taken each message the page sent, it cancels the running reply, and the state turns stopped.

### Approvals

A Page Conversation is attended like a chat, so a step waits for the owner wherever its [tool approval](tool-approval.md) asks.
The page is told that the reply waits.
The app shows a notice above the page, outside its frame, with a way to open the Session, where the owner answers.
The page never answers an approval, and page code can neither show nor hide the notice.
When the owner leaves the page, or its document changes, the notice goes, and the owner answers from Home ([home-feed](home-feed.md)).

### Refusals

Where chat works, the `api-server` still refuses it when the Agent is gone, does not wake or is at its [spend limit](spend-limits.md), and when the page's model cannot run.
The app refuses a conversation beyond the number a page may hold open.
Each refusal carries a reason the page can show, and stops only the chat, not the page's other calls.
The publish check warns the Agent about every page with a conversation, so the page shows something where chat is refused ([interactive-pages](interactive-pages.md#the-publish-check)).
The security log records each open and list that the `api-server` answers, with its outcome and never a message's text or a chat's title ([logging](logging.md)).

## Guarantees

- A page reads only its own conversations: the platform picks each one from the page, the name and the owner.
- A page never gets a step's input or result, the Agent's thinking, a verdict or a platform block of a prompt.
- A chat's title in the list is the start of the owner's own first message, never a title the harness gave.
- A conversation opens only for the artifact's owner, in the app, on the latest version of a page shown sealed.
- A page never answers an approval, and the notice of a waiting approval is outside its frame.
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
- Anyone who may write in the Agent's Sessions can still stop a reply in a Page Conversation.
  They can also take a waiting message out of its queue, or send it at once.
- Code inside the Agent's machine can claim any Sender, also the owner, and so write in a Page Conversation.
- Two tabs that send a first message at the same moment can create two Sessions; the older one wins at the next open.

## Related

- [interactive-pages](interactive-pages.md): the bridge, a page's prompts, its model and the publish check.
- [sealed-pages](sealed-pages.md): what a Sealed Page may load, and what it leaves open.
- [sessions](sessions.md): prompt delivery, the queue and the Sender.
- [session-loading](session-loading.md): how a client loads a Session and catches up.
- [tool-approval](tool-approval.md): when a step asks for approval.
- [features](features.md): internal features and who reads them.
