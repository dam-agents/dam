# Slack commands

Last verified: 2026-11-30

How a person runs the in-chat Slack commands without typing them: the menu the bare slash command opens.
What each command does and who may run it lives on [channels](channels.md), and which outcomes are guaranteed on [slack-guarantees](slack-guarantees.md).

## The command menu

`/platform` with no text answers with an ephemeral message, so the person stays in the conversation and nobody else sees it.
It lists the conversation's Agents, the default first, each with the mention that reaches it, its owner and its role.
Under each Agent sit Whisper, which opens the private thread, Make default where it is not the default, and a "more" control with ambient, channel history, whispers, deleting a post and disconnect.
The last row adds an Agent, closes the menu, and holds the person's approvals when they are linked and have owner requests in Slack on, the ignored apps, all commands and log in or out under its own "more" control.
A control carries the text of the command it stands for and runs through the same handler as the typed command, so both do the same thing under the same authorization.
The command's reply then takes the menu's place, so the menu is gone once an action is done.
Disconnect first swaps the menu for a confirmation, and the ignored apps for their own list, each with a way back.
"Your approvals" swaps the menu for the list `/platform approvals` answers with ([owner requests](slack-owner-requests.md#the-approvals-list)), and a click in that list draws it again in place.
The one-message whisper has no control, as it needs a text field; it stays `/platform whisper <agent> "message"`.
Slack has no disabled control, so an action the person may not take is left out; the command still checks again when a control runs.
The command is acknowledged at once and the menu follows through the command's response URL, so slow lookups never run into the three seconds Slack gives a slash command.
A click changes the menu through the response URL Slack sends with it, the only way to change an ephemeral message, and only a click in an ephemeral message runs a command.
A "more" control holds five items and a message 50 blocks, so the menu lists ten Agents and ten ignored apps and points at `/platform who` and `/platform ignore` for the rest.
`/platform help` and any unknown word show the usage line.
Ignoring an app and deleting a post take a message link, so they stay typed commands, and the menu says how to run them.

## How people find the menu

Slack itself offers the command only once someone starts to type it, so people learn about the menu from a **menu tip**: a message only they can see, after an Agent answered them.
It reads "Run `/platform` to see every agent here or whisper to one", which promises only what any member can do: see the Agents in the conversation, and whisper to an Agent whose owner allows whispers.
The tip goes out when a channel turn ends, to the person who started the turn, in the turn's thread, so it arrives right after the Agent's answer.
In a thread opened later, Slack can show the tip above the answer.
It goes only after a turn in which the Agent posted a message, in a channel or a group DM, and not after a whisper: in a 1:1 DM the command does not run, and a whisperer has already used it.
It is a lesson for new users, with the same limits as the note about an untagged reply: only a person who first used the platform in Slack less than three weeks ago, at most once a week, and never again once they ran the command, typed or from the menu.
Slack can drop a message only one person sees, after a reload or on another device, so the tip comes back a week later until the person has run the command.
A person who only reads and never talks to an Agent gets no tip: Slack does not tell an app who read a post, and a person needs the menu only once they talk to Agents.
The [Agent Footer](channel-turns.md#the-agent-footer) carries no hint, because a fixed line on every post and every thread reply repeats what most readers already know.

## Approvals

`/platform approvals` lists, privately and in any conversation, every request that waits for the caller as an owner, with the buttons or the form of each request's card.
A caller whose link came from an email pairing gets no list, and is told to run `/platform login` once first.
`/platform approvals on` and `/platform approvals off` write the caller's own switch of the experimental feature that gives them request cards, the same switch as in the settings tab; the list works either way.
Where the install sets that feature's mode to `off`, `approvals` is no command and the usage line does not name it, as before the feature.
What the list holds, what the switch changes and what the command says when the install pins the feature live on [owner requests](slack-owner-requests.md#rollout).
