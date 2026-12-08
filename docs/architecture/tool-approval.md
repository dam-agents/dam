# Tool approval

Last verified: 2026-12-02

**Tool approval** decides whether a harness runs a tool call without asking a person.
The platform names three choices: `ask` asks first, `auto` lets a classifier decide, and `bypass` runs every tool unasked.
Each harness keeps the choice in one of its own settings.
This page says who picks it, where it is kept, and which sessions it reaches.

## How it works

### What each harness offers

A harness's settings catalog says which of its settings holds the approval, and which of the three choices it offers.

- **Claude Code** keeps it in its permission mode.
  `ask` is Accept edits, so edits never prompt.
  `auto` is Auto mode, and `bypass` is Bypass permissions.
- **Bob** keeps it in its approvals option, which its process reads at start.
  It has no `bypass`.
- **Copilot** keeps it in its mode.
  Its one choice, Autopilot, is `auto`.
- **Pi and Codex** offer none.
  They run every tool unasked.

A Plan mode is not a tool approval, and no picker offers one.
The catalog marks a choice that waits for a person.

### The session's pick

A chat session picks its tool approval in the picker beside its model, below the chat input.
The picker shows only where the session's harness offers two choices or more.
The pick configures that session alone, from its next turn, and is saved in no default.
No Session Pair, profile, channel, schedule or Config panel holds a tool approval.

### The agent's tool approval

An agent may hold one tool approval of its own, for all its sessions.
It is a value of the agent, so it follows no profile and no model.
`dam agent update --tool-approval ask|auto|bypass` saves it, `default` removes it, and `dam agent get` shows it.
The api-server refuses a value that none of the agent's harnesses takes.
Before the agent's first `hello` its harnesses are unknown, so any value is saved.

The value reaches the runtime with the session defaults, so the runtime applies it without asking the api-server.
A session of any kind starts on it when it picked none: a chat, a `dam run`, a channel turn or a schedule fire.
A session's own pick always wins.
A change reaches a live session with its next prompt.

The runtime leaves the agent's value out, and the session starts as if there were none, in three cases:

- The choice waits for a person and nobody is there, as on a channel turn or a schedule fire.
  So an agent on `ask` still answers in Slack.
- The session's model cannot use the choice, as Haiku 4.5 cannot use Auto mode.
- The harness keeps approval outside its mode, as Bob does.

The agent's value sets the session's start mode, which the session does not save as its own pick.
So the session keeps following the agent's value.
A terminal session is not covered: its harness shows and switches the mode on its own screen.

With no agent value and no pick, the runtime derives the start mode from the catalog.
That is Auto mode on Claude Code, or the first mode the session's model allows where it cannot use Auto ([harness configuration](harness-config.md)).
The chat's picker shows the approval the session really starts on.

### Prompts a harness still raises

A harness can still ask before a call where its own rules say so, as Bob does before a write into `~/.bob`, even on Auto.
In a session nobody watches, such as a schedule fire, the prompt waits and reaches the owner in Slack and on Home ([owner requests in Slack](slack-owner-requests.md)).
On an addressed Slack turn of an owner who gets cards, it reaches the owner's turn card and waits for the answer.
On any other channel turn, the relay refuses it at once.

## Guarantees

- A session's own pick always wins over the agent's tool approval.
- A choice that waits for a person never applies to a session nobody watches.
- The runtime, the api-server's check and the chat's picker apply one rule, so what is saved and shown is what a session starts on.
- No profile, channel, schedule or Session Pair carries a tool approval.

## Related

- [harness-config](harness-config.md): how session settings reach a live harness.
- [channel-turns](channel-turns.md): what a refused call means on a channel turn.
- [slack-owner-requests](slack-owner-requests.md): how a harness prompt reaches the owner.
- [profiles](profiles.md): the model and settings a session runs on.
