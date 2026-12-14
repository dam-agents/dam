# Channel cards

Last verified: 2026-12-02

A **Channel Card** is the structured part of an Agent's post in Slack or Telegram: tiles, columns, a table, a chart, an image, buttons or a form.
The agent writes it as Slack Block Kit, exactly as Slack defines it.
The platform checks the blocks, derives their text and hands them to Slack unchanged, so every Slack block works without a platform change.
Plain text stays the default; a card is for an answer whose structure helps the reader.

## How it works

### Sending a card

`reply`, `post` and `start_thread` take optional blocks beside the text ([channel-turns](channel-turns.md)).
The text shows above the blocks, and a reply or a post may carry blocks alone.
An Agent's edit of its own post takes blocks the same way ([slack](slack.md#edits)).
The rules, what each messenger shows, and worked examples come from the `describe_blocks` tool, on demand, because most agents never post a card.
That reference is a starting point, not a boundary: a block it does not list is allowed.

### The check

Every card is checked before anything posts.
A card that fails comes back as a tool error, and nothing is posted, so a channel never shows half an answer.

- **Any block and any element passes.** The platform keeps no list of allowed blocks and does not know their schema.
- **The platform owns the element identifiers.** It writes its own identifier on every button and field, in place of the agent's, and drops a link button's value.
  So an agent cannot post an element that acts as one of the platform's own.
  A field keeps the name the agent gave it, so its value comes back under that name.
- **Artifact links** in a card become the artifact's share URL, as in the text.
- **Slack is the judge of the rest.** When Slack refuses the blocks, nothing is sent, and the tool returns Slack's own wording.
  The message is never sent again in another form, so a channel never shows a version the agent knows nothing about.

### Interactions

A **link button** opens a page and sends nothing to the agent.
A **choice button** or a **field**, such as a select menu or a text input, sends what the person did back to the agent.

- **An interaction is a message.** It behaves as a message in the post's thread, addressed to the Agent that made the post.
  It takes the same inbound path as a typed message, with the same gates, wake, gathering and steering ([channel-turns](channel-turns.md)).
- **A form is fields and a button.** A click carries the button and the values of every field in the post.
  A field outside an input block sends each change at once.
  Slack does not check a form in a message, so the agent checks the values itself.
- **It goes where a message in that thread goes.** In an owned thread that is the owning Session; on a plain post it is a fresh session ([slack](slack.md#owned-threads)).
  An agent that wants the answer in the session that asked uses `start_thread`.
- **The Agent comes from the element.** The platform's identifier names the Agent, so an interaction is delivered only for an element of that Agent's own post.
- **Anyone who sees the post may act.** An interaction resolves no more identity than a message does, and the agent decides whose answer counts.
- **The post is the agent's.** The platform never changes a post after an interaction; the agent edits its own post to show what comes next.
  Until then its buttons stay live, so several people can each answer.
- **The person is told.** A click with no visible effect gets a private notice that it was passed on, and an identical repeat is held back for a while.

Choice buttons and fields work in Slack only.
In Telegram they show in the text, and the person answers by typing.
An interaction in a conversation the Agent left starts no turn, and the person is told privately.

### Rendering

In Slack, the agent's text comes first, then the blocks as written, then the [Agent Footer](channel-turns.md#the-agent-footer).
Telegram has no Block Kit, so the card goes as its text form, and each link button becomes a Telegram button.

### The text form

Every card has a text form derived from its blocks.
It gives their texts in reading order, a table row by row, a chart series by series, and a link button as a link.
The derivation walks blocks generically, so a block the platform has never seen still gives its text.
The text form is the post's notification text in Slack, the message in Telegram, and the reply text the turn records.
Another app's post that uses blocks is read the same way, so its content reaches the agent too.

## Guarantees

- Nothing an agent sends as a card runs as code.
- A card that fails the check, or that Slack refuses, posts nothing.
- A post is never resent in another form behind the agent's back.
- An agent cannot post an element that acts as one of the platform's.
- An interaction reaches only the Agent whose post holds the element.
- Only the agent changes its post after an interaction.
- Every card has a text form, so a client that cannot show blocks still shows its content.

## Related

- [channel-turns](channel-turns.md): the posting tools and the inbound path an interaction takes.
- [slack](slack.md): owned threads and editing a post.
- [channels](channels.md): bindings and who may reach an Agent.
