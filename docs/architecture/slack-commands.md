# Slack commands

Last verified: 2026-12-01

How a person runs the in-chat Slack commands without typing them: the menu the bare slash command opens.
What each command does and who may run it lives on [channels](channels.md), and which outcomes are guaranteed on [slack-guarantees](slack-guarantees.md).

## The command menu

`/platform` with no text answers with an ephemeral message, so the person stays in the conversation and nobody else sees it.
It lists the conversation's Agents, the default first, each with the mention that reaches it, its owner and its role.
An Agent with a [post-only binding](slack-outbound-reach.md#post-only-binding) is not in the menu, because nothing in it applies to an Agent nobody can talk to; `/platform who` names it and `/platform unbind <agent>` removes it.
Under each Agent sit Whisper, which opens the private thread, Make default where it is not the default, and a "more" control with ambient, channel history, whispers, deleting a post and disconnect.
The last row adds an Agent, closes the menu, and holds the person's approvals when they are linked and have owner requests in Slack on, the ignored apps, all commands and log in or out under its own "more" control.
A control carries the text of the command it stands for and runs through the same handler as the typed command, so both do the same thing under the same authorization.
The command's reply then takes the menu's place, so the menu is gone once an action is done.
Disconnect first swaps the menu for a confirmation, and the ignored apps for their own list, each with a way back.
"Your approvals" swaps the menu for the list `/platform approvals` answers with ([owner requests](slack-owner-requests.md#the-approvals-list)), and a click in that list draws it again in place.
Whisper opens the thread with no question; asking one at once stays the typed `/platform whisper <agent> "message"`, as it needs a text field.
Slack has no disabled control, so an action the person may not take is left out; the command still checks again when a control runs.
The command is acknowledged at once and the menu follows through the command's response URL, so slow lookups never run into the three seconds Slack gives a slash command.
A click changes the menu through the response URL Slack sends with it, the only way to change an ephemeral message, and only a click in an ephemeral message runs a command.
A "more" control holds five items and a message 50 blocks, so the menu lists ten Agents and ten ignored apps and points at `/platform who` and `/platform ignore` for the rest.
`/platform help` and any unknown word show the usage line.
Ignoring an app and deleting a post take a message link, so they stay typed commands, and the menu says how to run them.

## How people find the menu

Slack itself offers the command only once someone starts to type it, so people learn about the menu from the Agents' own posts.
The [Agent Footer](channel-turns.md#the-agent-footer) of an Agent's first answer in a new thread ends with a hint that names the command, after the link.
A new thread is the one under a person's top-level message in a channel or a group DM: the turn that the message starts opens it, and the first post of that turn through `reply` takes the hint.
Everyone who reads the thread sees the hint, also people who only read, but only once: the Agent's later posts there and its later turns in the thread give none.
An Agent tagged for the first time in a thread that already exists gives no hint there, because its turn starts from a reply in that thread.
Posts that an Agent starts on its own, with `post` or `start_thread`, get no hint, so a scheduled report does not show it every time.
When two Agents answer one message, each first answer carries the hint: the footer of one Agent never depends on what another Agent posted.
The turn records the hint as soon as a post takes it, so a post that then fails has used it, and the Agent's retry goes without it.
The hint promises only what any member can do: see the Agents in the conversation, and whisper to an Agent whose owner allows whispers.
It names the slash command because a person must type it, and it credits nothing, so the footer's label stays without a brand.
It is text in the footer's own element, so the footer's URL parses as before, and an edit keeps it only on a post that had it.
It does not get a block of its own: the text an Agent reads of a post leaves the footer out, and a block of its own would reach every Agent's history.
A 1:1 DM, a whisper thread included, gets no hint, because its reader already reached the Agent.

## Approvals

`/platform approvals` lists, privately and in any conversation, every request that waits for the caller as an owner, with the buttons or the form of each request's card.
A caller whose link came from an email pairing gets no list, and is told to run `/platform login` once first.
`/platform approvals on` and `/platform approvals off` write the caller's own switch of the experimental feature that gives them request cards, the same switch as in the settings tab; the list works either way.
Where the install sets that feature's mode to `off`, `approvals` is no command and the usage line does not name it, as before the feature.
What the list holds, what the switch changes and what the command says when the install pins the feature live on [owner requests](slack-owner-requests.md#rollout).
