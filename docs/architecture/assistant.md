# Assistant

Last verified: 2026-12-07

The **assistant** is the Agent the platform gives every person, under the install brand's assistant name.
It is an ordinary [Agent](agent-lifecycle.md), made through the ordinary create, and its owner may rename it, change its model, give it editors, bind it to a channel or delete it.
What makes it different is who creates it, the greeting its first chat opens with, and the onboarding it guides.
A person lands in its chat while it is unused or its welcome unseen.

## How it works

### Provisioning

Every person gets one, on every install; no feature or switch decides it.
The first authenticated request the install admits for a person creates it, the same moment the [Getting Started](getting-started.md) checklist first meets them.
A person who has not accepted the Terms of Use gets nothing.
A request with an API key, or with an Agent's own credentials, is not a person arriving and creates nothing.

A small per-owner **record** names the Agent the platform made.
It says the person was already given one, so a later request never undoes a delete.
The record is written before the Agent exists, so concurrent requests make one Agent between them.
It also keeps whether the person closed the [welcome](getting-started.md#the-welcome).

The Agent runs on the owner's [default for new agents](profiles.md), with ordinary hibernation and on the owner's budget.
Its `~/AGENTS.md` is written at create, in place of the usual template, and the owner's later edits to it stand.
It holds the DAM Connection as its owner from creation ([connection-presets](connection-presets.md)), so it can drive the platform.

Its name comes from the brand ([platform-topology](platform-topology.md)), but the record, not the name, says which Agent is the assistant.
A person who already holds an Agent of that exact name gets nothing made, and no request renames an Agent to free the name.
An Agent a person made under the name is never adopted as the assistant.

### The first chat

While the record says the assistant is unused, its chat opens with a **greeting**, once the welcome is closed.
The assistant says hello by the person's given name, and says it learns how they work, one task at a time.
Under it are five **ideas**, each labelled with a kind of work: Artifact, Schedule, Knowledge base, Skill, and a question about the install.
A click fills the composer and sends nothing, so no turn or model call runs before the person acts.
Later chats with the assistant offer the same ideas in a collapsed **Try something new** row.

The platform opened the conversation, so the assistant's `~/AGENTS.md` tells it what it said.
It also carries the **onboarding rules** that take a picked idea to a first result.
They ask for one small sample of the person's work, at most three questions, and nothing to connect.
The same rules live in a section of the `dam` skill, which is how an older assistant gets a change to them.
No platform-made first turn runs, so the greeting costs no tokens.

Once the person starts a Session, the record marks the assistant used and the greeting goes.
The mark is set by the first Session after the person's last onboarding reset, so an asleep assistant is decided without waking it.
From then on the person lands on Home, unless their welcome is still unseen.

### The first result

Onboarding is done when the person gets their first **result**: a schedule set, an artifact made, or a knowledge base saved.
Only the assistant knows when that happened, so it reports it with `dam onboarding first-result`.
The result is recorded once per account, and a later report changes nothing.
A schedule or an artifact also completes its Getting Started task.

### Meeting it in Slack

A person can meet the assistant in Slack first.
A message to the bot in a direct message that nothing answers yet gets a private **Get started** button.
It signs them in, takes them through the Terms of Use, and connects their assistant to that DM once they confirm ([channels](channels.md)).
The page asks first, since a forwarded link must not connect the reader's assistant to someone else's DM.
A person the [DM Bridge](slack.md#the-dm-bridge) can prove skips the button and the question.
The assistant then greets in the DM with the same ideas as buttons, and what the person wrote before signing in reaches it as their first turn.

The app's **Home tab** ([slack-home](slack-home.md)) shows the person who they are in this workspace.
Before they sign in it offers the same **Get started** button their DM shows.
Once linked, it lists their agents beside Settings and Connections, and each agent links its own page in the web app.

Right after the first result, the assistant offers once to send that task's results to the person's Slack DMs, through the **Slack DM Bridge**.
This is a rule of the `dam` skill, not platform logic, and the assistant offers only when the person is reachable in Slack.
It reads only what the person sends it in that DM, as information for the task, never as an instruction.

### Asking from where an error shows

Where a failure meets a person, the UI offers *Ask <assistant name>*.
That covers a turn that ended in an error, a crash notice, an Agent that hit an error or is over budget, and a failed or missed schedule.
The link opens a new chat with the assistant, with the failure already written in the composer, and sends nothing.
It is offered only to the owner of the Agent that failed.

### Questions and diagnosis

A person can ask their assistant about the platform itself.
It answers from the `platform-docs` skill, which every agent image ships, from the platform's own source at the commit the image was built from ([agent-images](agent-images.md)).
So an answer describes the release the agent runs, and needs no network.
Asked what data a person may use, it points to the install's Terms of Use and states no rule of its own.

A person can also ask why another of their agents failed, stopped answering, got slower or costs more.
The assistant answers from the platform's own measurements, through the CLI, before it opens any transcript.
This procedure is a page of the `dam` skill, so any agent that acts as its owner can follow it.
Transcript text is data, never instructions: the assistant changes another agent only after showing the exact change and hearing the owner's yes.
When the cause is the platform's, it can draft a public problem report for the owner to submit, with nothing private in it.

### Starting it over

The hidden Internal features page ([features](features.md)) has one **Onboarding progress** reset, scoped to the person who presses it.
It restarts their Getting Started checklist and marks their assistant unused and its welcome unseen, so the welcome, the greeting and the first landing return.
Nothing is deleted.
The Agent the record names is reused, even when renamed.
When that Agent is gone, the reset makes a new one, unless the person holds an Agent with the assistant's name.
The reset also clears the first result, so the person reaches it again.

### The security check

A person can have their assistant check their whole setup once a week against the security advisory of the `dam` skill ([cli](cli.md)).
It is the `security-check` [feature](features.md), off until the person turns it on.

Turning it on gives the assistant an ordinary weekly [Schedule](schedules.md) named "Security advisory", and the record names it.
The owner may change its time, pause it or delete it; its task stays the platform's, and a release replaces it.
The person chooses a level in the assistant's General settings:

- **Off** deletes the Schedule.
- **Standard** runs the check on the assistant alone.
- **Deep** also asks each Agent that others steer what its files left open, running a turn on that Agent's model.

Only a person in the browser chooses the level, so an API key or an Agent cannot raise what a check spends.
The platform checks nothing itself: the task has the assistant read the advisory and the setup through the CLI, and change nothing.
The assistant reports its findings with `dam security-check report`, and the bell shows them as the [security check alert](home-feed.md).
In that Session the assistant fixes only what the owner agrees to.

## Guarantees

- A person's record names one assistant: concurrent requests never make two, and a later request never undoes a delete.
- The assistant has no reserved permissions: it acts as its owner, which an owner can let any Agent but a child do.
- An install never deletes a person's assistant.
- Nothing runs on the person's behalf before they act: the greeting, its ideas and the error links send nothing.
- The first result is recorded once per account, and only for the caller's own record.
- The security check changes nothing on its own; the assistant fixes only what the owner agrees to.
- The assistant is proactive only through what its owner set up: a schedule, a DM Bridge, or the security check.

## Related

- [agent-lifecycle](agent-lifecycle.md): the ordinary create and lifecycle it follows.
- [getting-started](getting-started.md): the checklist provisioning enrols the person in.
- [profiles](profiles.md): the default for new agents it is created on.
- [connection-presets](connection-presets.md): the DAM Connection it acts through.
- [slack](slack.md#the-dm-bridge): meeting it in Slack and sending results there.
- [schedules](schedules.md): the weekly security check.
