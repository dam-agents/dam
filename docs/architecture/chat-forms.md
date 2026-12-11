# Chat forms

Last verified: 2026-12-11

An Agent can put interactive UI into its reply in the web chat, such as a form, a set of choices, a card or a diff.
The format is [A2UI](https://a2ui.org) 1.0: the Agent describes the UI as data against a component **catalog**, and the chat draws it with the app's own components.
Nothing the Agent sends runs as code in the browser, and the user's answer goes back to the Agent as text in their next prompt.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/chat-forms-transport.dark.svg">
  <img src="../diagrams/chat-forms-transport.light.svg" alt="The chat sends a prompt with its renderer capabilities; the harness replies with an A2UI block, which the agent-runtime checks and sends back for a fix when it fails; the user's answer returns in the next prompt">
</picture>

## How it works

### The conversation is the transport

No tool carries a form, and there is no side channel.
Everything travels inside the Session Transcript:

1. While the Agent's forms are on, the web chat attaches its **renderer capabilities** to every prompt: the catalogs it draws and the owner's chat form settings for the Agent.
   The platform adds the same announcement to the [Kit Onboarding and Kit Update](starter-kits.md) briefings it composes.
2. The Agent's reply holds an A2UI block: messages that create, update or delete **surfaces**, one drawn form or card each.
   The chat cuts the blocks out of the reply and renders the rest as markdown.
3. A button press travels back as an A2UI **renderer message** in a block of the user's next prompt.
   A surface that asks for it also gets its whole **data model** attached, so the Agent sees the form's current state.
   In the user's own message the chat shows a short summary of the action and the values sent.

An Agent uses forms only in a conversation that announces them.
Channel turns never carry the announcement, so in [Slack and Telegram](channels.md) the Agent asks in plain text.

### The skill

Agents learn the format from the `platform-chat-forms` [platform skill](skills.md#platform-skill), which ships in the base image.
It names the catalogs, components, functions and rules, with worked examples.
Where the context supports one, it asks the Agent to preselect a recommended answer and say why.
Matters of taste, values only the user knows and risky choices stay empty.

### The platform's check

When a turn ends, the agent-runtime checks the reply to every prompt that announced the capabilities.
It uses the same code the chat draws the blocks with.
The chat draws each text part of the reply on its own.
A tool call, a thought or an image between two texts, or a new message id, starts a new part.
So a block that one part opens and a later part closes fails the check.
A reply that fails goes back to the Agent without the user acting.
The runtime sends the Session a new prompt that lists the problems and asks for the whole reply again.
The chat hides that prompt and shows that the Agent is fixing the form.
After two failed fixes, the next prompt asks for plain text and announces no capabilities, so the loop ends.

The Agent can also check a reply before it sends it, with `dam chat-form check`.
The command reads the Agent's chat form settings through the API and runs the same check on the Agent's own machine.
It is optional: it only saves the round trip the platform's check would make.

A block the platform's check did not send back, for example because the user already sent another message, shows its errors under it.
A button forwards them to the Agent, and a second button asks the Agent for plain text instead.

### Chat form settings per Agent

The owner sets how each Agent may use forms, in its Interactive chat section:

- **When to use them**: for questions and results, only for questions, or never.
- **Questions per form**: the Agent decides, all at once, or one at a time.
- **Suggested answers**: pick for me and say why, recommend and let me pick, or none.
- **Chat input**: whether the Agent may lock the message box until a short form is answered.

The settings travel inside the capability announcement, so a change applies from the next message, without a new session.
With forms off, nothing is announced and the check command tells the Agent to ask in plain text.
The check reports a form that goes against a setting, and the chat ignores a lock the owner did not allow.

### Surfaces across a session

The chat replays every block of the session in order, so a surface outlives the reply that created it.
A later reply may update a surface or delete it, and the surface re-renders where it was created.
A surface accepts input until the user answers it, or answers a newer surface.
So the user cannot answer a question the Agent has moved past.
No surface accepts input while the Agent's reply streams.
The user's unsent edits live in the browser tab's memory, so they survive scrolling and switching sessions, but not a reload.

A surface may ask the chat to **lock the message box** while it waits for an answer.
The lock holds only while the newest finished reply holds that surface, valid and complete, with a button that sends an answer.
Sending the form, or any newer reply, ends the lock.

### Catalogs and validation

Two catalogs are supported.
The A2UI **basic catalog** holds layout, text, media, inputs, buttons, tabs and dialogs.
The **platform catalog** adds callouts, badges, switches, code blocks and diffs.
Messages and components are checked strictly against the 1.0 schema, so an unknown component or property is an error, not a guess.

Values in a surface can be literals, data bindings, or calls to catalog functions: formatting, validators, logic and opening a link.
They run in the browser.
**Checks** attach validators to inputs and buttons: a failed check shows its message under the input and disables the button until it passes.

## Security

- The Agent sends data, never code: no HTML, no scripts, no iframes.
  The chat maps every component to an app component.
- Media loads only over HTTPS, and a link opens only over HTTP or HTTPS, in a new tab, from a click.
- Regular expressions in checks are screened for catastrophic backtracking before they run.
- The skill tells the Agent never to ask for passwords, tokens or keys: credentials go through [connections](connections.md).
  A value typed into a form reaches the transcript as plain text.
- Renderer messages are ordinary prompt text, and carry no authority beyond the user's own message.

## Guarantees

- Forms render only in a conversation that announced them; channels never do.
- A block with any error never locks the message box, so a broken form cannot leave the user without a way to answer.
- The platform's check gives up after two failed fixes and asks for plain text.
- The chat answers an Agent's function call by itself at most three times in a row before a person writes.
- A read-only view draws surfaces without input.

## Related

- [starter-kits](starter-kits.md): Kit Onboarding and Kit Update, the first users of forms.
- [channel-cards](channel-cards.md#interactions): how an Agent asks with buttons in Slack instead.
- [skills](skills.md#platform-skill): platform skills.
- [sessions](sessions.md): the Session Transcript.
