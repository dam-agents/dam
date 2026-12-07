# Chat view

Last verified: 2026-12-07

## Overview

The **chat view** is where a person works with an Agent: the conversation, the composer under it, a header above it with the agent menu and the Agent's status, and a thin strip across the top with the notifications bell.
The transcript, its Sessions and how a reply streams in are on [sessions](sessions.md) and [platform-topology](platform-topology.md); this page covers what the view itself offers around the conversation: the sections beside it, the composer's example and + menu, and the Agent's settings modal.
None of it adds a rule of its own: every switch it shows is the call the Agent's settings make, under the same permissions.

## Room for the conversation

An Agent's chat gives the conversation the room by default.
Its Files and Artifacts sections start closed, and the browser keeps each choice per Agent, for this person: every Agent's chat opens its sections as the person left them there, and an Agent they never opened one for starts closed.
Whichever of the Agent's browser, Git Changes and Processes is left docked beside the conversation is kept per Agent the same way and comes back whenever its chat is opened again, after a reload too; an open file, artifact, process output or delegation is not kept, as it may be gone by then, and once one takes the docked panel's place, nothing comes back.
The Agent's avatar and name, with a down chevron that says it opens a menu, are one button, the **agent menu**, as the design's chat refresh draws it and its design review settled: *Rename* (a dialog), set apart by a divider, then *Artifacts* and *File tree* (checked while open, opening their section in a 320 px column beside the conversation, stacked when both are open), *Git Changes* once the Agent has answered that it has a repository, *Add editors* (the settings' People) and *Agent settings*.
Rename and Add editors show only to a viewer whose Agent Permissions allow them; the menu has no messenger items, Delete or Leave, which are in the **Agent actions** menu of the Agent's sidebar row and Home card ([home feed](home-feed.md)).
The design has no other way to open the browser or the processes, so *Browser* and *Processes* are items of the same menu, checked the same way, for an Agent that has them.
The Agent's processes dock beside the conversation, as its running count opens them too; a phone keeps them in its sections screen, with Files and Artifacts.
The header flanks the messages' column, as the design review drew it: where the chat is wide enough, the agent menu ends just outside the column's left edge and *New chat*, as the design draws it, starts just outside its right edge; a narrower chat has no room beside the column, so both sit inside it, at the messages' edges.
*New chat* is always there, so the header keeps its balance; on a new, empty chat it starts nothing and puts the cursor in the composer.
The strip across the top shows its border while anything is open beside the conversation.
A new chat's empty composer has focus and shows example prompts in place of its placeholder, one at a time, to show what an Agent can be asked; Tab puts the one showing in.
The examples are the design's list, the same for every Agent.
A chat with a conversation, or an assistant's greeting with a first task of its own, keeps the ordinary placeholder.

## The Agent's settings modal

The Agent's settings are a modal, and only a modal: there is no settings page beside it.
The modal is the app's own, mounted beside its other overlays, so *Agent settings* opens it wherever the person is: in the **Agent actions** menu of a sidebar row and of a Home agent card, as in the chat's agent menu; so do every prompt and notice that sends a person to a setting — a provider to connect, a spend limit, a disabled Agent's *Enable* — each on its own section.
Every way into the Agent's settings from its chat — the agent menu's *Agent settings* and *Add editors*, a reply's agent name, the empty chat's avatar, and the model pickers' *Manage providers* and *Configure defaults*, at the Providers section — opens the same modal over the chat: all of the Agent's sections and its restart bar, with the open section kept in the modal rather than in the address, so the conversation stays where it was.
The modal's banner shows the Agent's avatar, which opens the avatar picker, and its name; its editable name and avatar head the General section too.
The modal keeps every section, Browser too for an Agent with a browser; the section list, two lines a row, scrolls up and down on its own when it does not fit and never sideways, and the open section scrolls beside it, its bar clear of the content.
The old agent page's address, `/sandboxes/<id>/<section>`, which the server still writes into Slack and Telegram messages and spend alerts, opens the Agent's chat with the modal on that section, never Not found; the address becomes the chat's and keeps an `#anchor` the modal scrolls to, and a sign-in started in the modal returns to it the same way, on Connections.
A link in the modal that leads to another page, such as Manage providers to Settings, closes the modal, so the page does not open hidden behind it.

## A turn that failed

A reply whose turn ended in an error shows the platform's card under it, naming what went wrong and where to fix it; for the Agent's owner, and never in the assistant's own chat, the card also offers *Ask <assistant name>*, which opens the assistant's chat with the failure already in its composer and sends nothing ([assistant](assistant.md#asking-from-where-an-error-shows)).

## The composer's + menu

The composer's + menu is the other way to change an Agent from its chat: next to attaching a file, it lists the Agent's skills, schedules and Connections as the design draws them — the Agent's skills surface in a compact form, with the same groups as its settings, each schedule as a card with its switch and the Schedules section's ⋮ menu, the Connections the Agent holds in one card per service with each row's menu — and opens each one's usual create dialog.
For skills and schedules it also offers to describe one, which leaves a starting prompt in the composer, in place of any draft, and sends nothing, so a person learns that the Agent can set these up itself.
Every switch is the same call the Agent's settings make, under the same permissions, so the menu adds no rule of its own.
