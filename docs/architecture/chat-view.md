# Chat view

Last verified: 2026-12-10

The **chat view** is where a person works with an Agent in the browser.
It holds the conversation, the composer under it, a header with the agent menu, and a thin strip across the top with the notifications bell.
This page covers what the view offers around the conversation: the sections beside it, the composer, and the Agent's settings modal.
The transcript and how a reply streams in are on [sessions](sessions.md).

## How it works

### Room for the conversation

The conversation gets the room by default.
The Files and Artifacts sections start closed, and the browser keeps each choice per Agent for this person.
A docked panel, such as the Agent's browser, Git Changes or Processes, comes back when the chat opens again, after a reload too.
An open file, artifact or process output is not kept, as it may be gone by then.

### The agent menu

The Agent's avatar and name in the header are one button, the **agent menu**.
It holds Rename, Artifacts, File tree, Git Changes for an Agent with a repository, Add editors and Agent settings.
It also opens the Agent's [processes](agent-processes.md), for an Agent that has them, and its [browser](browser-panel.md) while that browser has a page open or its panel is open.
Rename and Add editors show only to a viewer whose permissions on the Agent allow them ([access](access.md)).
Delete and Leave are not here: they are in the **Agent actions** menu of the Agent's sidebar row and Home card ([home feed](home-feed.md)).
*New chat* sits at the other end of the header, and on an empty chat it puts the cursor in the composer.

### The composer

A new chat's empty composer has focus and shows example prompts, one at a time, to show what an Agent can be asked.
Tab puts the one showing into the composer.
The examples are the same for every Agent.

A chat whose channel dropped reconnects at once when its tab comes back to the front, rather than waiting out a backoff that a background tab slows.

The composer's **+ menu** is the other way to change an Agent from its chat.
Beside attaching a file, it lists the Agent's skills, schedules and Connections, and opens each one's usual create dialog.
For skills and schedules it also offers to describe one in words.
That leaves a starting prompt in the composer and sends nothing, so a person learns that the Agent can set these up itself.

### The Agent's settings modal

The Agent's settings are a modal, and only a modal: there is no settings page.
It is mounted beside the app's other overlays, so it opens over wherever the person is.
The chat's agent menu, a sidebar row, a Home card, and every prompt that sends a person to a setting open it, each on its own section.
Opened from the chat, the modal keeps the open section to itself, so the conversation stays where it was.
The old agent page's address, which Slack, Telegram and spend alerts still carry, opens the Agent's chat with the modal on that section.
A link in the modal that leads to another page, such as Manage providers to Settings, closes the modal, so the page does not open hidden behind it.

### The agent at work

While the Agent has a prompt to answer and has written nothing yet, its reply shows last with working dots.
That covers a prompt with nothing ahead of it, which waits only for the Agent to start it.
Such a prompt shows as a sent message, as it did when it was sent, with nothing to edit.
A prompt that waits behind another shows in the queue, where it can be edited or removed ([sessions](sessions.md)).

### An Agent the reply links to

An Agent shows the user another Agent by pasting into its reply the line that `dam agent create --parent` and `dam run` print, as the `dam` skill teaches.
That line is a link: `[<name>](platform://agent?id=<agent id>&session=<session id>)`, with no session after a create.
The chat renders it as an **Agent Card**: the Agent's avatar, its name and its state.
It reads them from the Agents list the viewer already has, never from the link, and makes no call of its own.
The card says "Sub-agent" when the Agent's stored parent is the Agent of this chat ([sub-agents](sub-agents.md)).
A click opens that Agent's chat, on the linked Session when the link names one.

A card shows only for an Agent the viewer lists.
An Agent the viewer does not list, an id of another shape or a link of another shape shows the link's text alone, and goes nowhere.
The chat reads no command output for Agents: only a link in the reply makes a card.

### A turn that failed

A reply whose turn ended in an error shows a card under it, naming what went wrong and where to fix it.
For the Agent's owner, the card also offers to ask the [assistant](assistant.md#asking-from-where-an-error-shows).
That opens the assistant's chat with the failure already in its composer, and sends nothing.
The assistant's own chat never offers it.

## Guarantees

- The view adds no rule of its own: every switch it shows makes the same call as the Agent's settings, under the same permissions.
- Leaving a starting prompt in the composer never sends it.
- An Agent Card shows only what the viewer's own Agents list holds, so a link reveals no Agent the viewer cannot see.

## Related

- [sessions](sessions.md): the transcript, Sessions and streaming.
- [chat-forms](chat-forms.md): forms and cards an Agent puts into its reply.
- [sub-agents](sub-agents.md): the Agents a parent makes and links to.
- [browser-panel](browser-panel.md): the Agent's browser beside the conversation.
- [home-feed](home-feed.md): the sidebar and the Agent actions menu.
- [access](access.md): the permissions a viewer holds on an Agent.
