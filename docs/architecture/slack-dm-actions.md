# Changes asked for in the Slack DM

Last verified: 2026-12-08

A person can ask their assistant, in their own direct message with the app, to change something of theirs.
The assistant only proposes: the platform posts the exact change as a card in that DM, and applies it only when the person presses Confirm there.
This page owns the rule for what may act from Slack, the eligible message, and the card.

## Enabling it

The feature is **off on every install** until an operator names a mode for it, which is meant for dev and test installs.
Enabling it for real people waits for two changes of their own.
The platform's agents stop acting with their owner's credential, and the owner's instruction file becomes one the platform alone edits.
Until both land, the self-writes under [the agent's judgement](#the-agents-judgement) stand as they do today.

## How it works

### The one change it ships

The first change kind is creating an agent and connecting it to one channel.
The card names the agent, its purpose and its channel, with the channel's workspace.
It says that the channel's members will use the agent on the person's account and budget, and names the model it will run on.
Confirm creates the agent, binds it to the channel in the DM's workspace, and posts a join notice.
That notice names the agent, tags its new owner and says how to reach it.
Cancel creates nothing.
Every other change a person can make in the web app is out of this feature's reach: the assistant links the page where it is done.

### An eligible message

The platform decides this, never the model.
A message can be the person's own request only when all of these hold.

- The feature is on for the person, in the install's mode and by their own switch.
- The conversation is their 1:1 DM with the app, bound to their assistant, and the assistant is the one the install's record names.
- The message is one fresh top-level message, or one in a thread the platform positively read as ordinary, from the person the DM's verified counterpart is.
- The platform made nothing of it: it is not a card click, a hand-off, a replay of a message written before a sign-in, a catch-up, an edit or a nudge.
- Its raw shape is plain: no forward, share, unfurl, attachment, file, quoted block or other envelope the platform does not name.
- The person's Slack account is proven to be theirs in that workspace, afresh, as the DM Bridge proves it.

Only then does the platform give that turn a one-shot **capability**.
It is a random value, kept on the server and bound to that message, DM, assistant, person and turn.
The turn's contract carries it inside the platform's own words.
The assistant spends it once, by asking the platform to propose the change.

### The card and the click

The platform draws the card from the stored change, not from the assistant's words.
Every field is bounded and rendered literally, so no name or purpose becomes a link, a mention or a card of its own.
The card names the destination's channel and workspace, with both ids, and the Connection it runs on.
The card is a platform post: no Agent Footer, no unfurling, and no agent ever reads it as conversation.

A button carries an opaque handle that authorizes nothing by itself.
A click counts only when the authenticated Slack receiver delivers it, on a message surface.
The clicking person must be the DM's own, on the very message the platform posted, in the proposal's workspace, before it expires.
The click re-proves everything the proposal proved and compares the plan the card showed with the one that would apply.
A renamed destination needs a new card.
A Cancel, a later card for the same channel, an expiry, a second delivery and a Create agent all compete for one recorded answer, and exactly one wins.

The platform applies the confirmed change through the same owner-scoped service the web app uses, as the owner.
It applies the plan the card showed: the profile, the harness, its model, its settings and its Connections.
It reserves the new agent's identity before it creates anything, and never adopts an agent already at that id.
It reads back what the create persisted, never through a runtime that has not started.
Where any of them differs from the card, nothing is shared and the owner goes to the web app.
One transaction writes the channel binding and the outcome together.
It re-reads the proposal there, then the identity link and the assistant's DM binding.
The link is read as an incarnation counter that every change to the person's authority increments, deletion included.
The binding is read as its exact owner, workspace, conversation and Bridge generation.
So a change that moved in between writes nothing, even when a link is given back to the same owner.
The new binding is inserted, never written over: a conversation that already has one refuses the change.
Nothing this feature creates is ever deleted.
A change whose agent was created but could not be connected is reported as exactly that, with the link to the agent's page where its owner finishes it.
An agent an earlier attempt may have left behind is never reused or bound.
Its owner is sent to the web app instead, where they can see what it was granted since.
A click whose replica stops before it finishes is never run again.
After every wait it checks that it still holds its claim, and starts nothing when it does not.
Once its claim's lease is past, the platform ends it on its card as a report-only outcome with the agent's page.
It also voids the claim, so no later click or old replica can act.
A create that happened is always reported with its page, whatever stopped the bind.

## Guarantees

### Guaranteed by the platform

- Nothing an agent proposes changes anything until the person presses Confirm on the platform's own card.
- A card is answered only in the DM, workspace and message it was posted as, by the person the DM belongs to, while it is open.
- One proposal applies at most once, however many times its button is delivered.
- A change whose create plan moved since the card was drawn is not applied.
- A change that is applied is applied by one transaction that also writes the binding, and an agent it created is never deleted.
- The name, purpose and channel are rendered literally and bounded, and the join notice carries none of the purpose.
  That notice is a platform post: names and usage are plain text, and only the owner's mention is markup.
- A recognized credential in a proposed name or purpose is refused before it is stored or shown.
  The reply says to revoke it and links the page where Connections are managed.
- A channel member's words, a whisper, a forwarded message, a file, a quote, a card click and another agent's words change nothing.
- Only the person's assistant is offered a proposal; another agent in the same DM never is.
- With the feature off, nothing a person sees or does changes: no card, no capability, no sentence in a turn, and an outstanding card redeems nothing.
  The platform still ends an expired offer and a claim past its lease in the database, and drops their text on schedule.
  A card is redrawn only where a worker exists and the owner's switch still allows it.

### The agent's judgement

- Telling a request from material is the model's judgement, not the platform's.
  A message with no envelope at all can still carry pasted text that reads like an instruction, so the turn's contract calls it material and the click remains the authority.
- Whether to propose at all, and how to word the purpose it proposes, is the agent's decision.
- An agent's own instruction file, its schedules and its skills follow its owner's instructions and its judgement on a Slack turn.
  The platform writes none of them on that turn, and nothing here makes an agent obey a message it should refuse.
  This is why enabling the feature for real people waits for the instruction file to become the platform's own.

### Depends on setup

- The feature's mode: the chart keeps it off, and so does the api-server for an install that names no mode for it.
  An install enables it only where it is safe to try, and a person's own switch applies only where it leaves the feature to them.
- **Trusted workspaces** for the DM Bridge, which is what proves the person's Slack account.
- The app being in the channel the person names; without it the reply asks them to invite it first.
- An agent that reaches the platform's tools at all, which every agent of the install does.

## Related

- [slack](slack.md): the DM Bridge, identity links and the DM's own rules.
- [channels](channels.md): what a binding is and who may drive an agent.
- [channel-turns](channel-turns.md): how a message becomes a turn, and the tools it answers with.
- [slack-owner-requests](slack-owner-requests.md): the approvals a card answers today.
- [assistant](assistant.md): the agent a person's DM connects.
- [features](features.md): what a flag decides, and what it never authorizes.
