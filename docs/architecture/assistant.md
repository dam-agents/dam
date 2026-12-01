# Assistant

Last verified: 2026-12-01

## Overview

The **assistant** is the Agent the platform gives a person under its own brand's assistant name: it appears in their agent list and their sidebar like any other Agent, has its own avatar, chat, sessions, schedules, skills, providers and model, and it is the first thing they land in while it has never been used.
It is not a second kind of Agent — it is an [Agent](agent-lifecycle.md), created through the ordinary create, so everything on [agent-lifecycle](agent-lifecycle.md), [sessions](sessions.md), [agent-editors](agent-editors.md), [channels](channels.md) and [agent-avatars](agent-avatars.md) applies to it unchanged: its owner may rename it, change its model and provider, give it editors, bind it to a Slack or Telegram conversation, and delete it.
What makes it different is who creates it, and the greeting its first chat opens with.

Its name is the install's, not the code's: it comes from the brand (`brand.assistantName`, `Dammy` in the chart) and reaches the api-server and the UI the way every other brand value does ([platform-topology](platform-topology.md)).
The platform makes the Agent, and the record says which one it is: everything that treats it as the assistant — the greeting, the landing, the reset — speaks about the Agent the record names, not about a name in a list.
The name still belongs to whoever holds it: an Agent of the person's already called that, matched exactly and case-sensitively, is why nothing is made, and no request ever renames an Agent to free the name or makes a numbered second one.
An Agent they made under the name is never adopted as the assistant either — it is theirs, without the greeting or the standing instructions the platform writes.

## Provisioning

Every person gets one: the assistant is not a [feature](features.md), and no install mode and no switch decide it.
An existing account gets one at its next request, as a new one does.
Deleting the Agent deletes it — it is theirs, to keep, rename or delete — and nothing makes another until they reset their onboarding ([where it appears](#where-it-appears)).

**The first admitted request is the trigger**: it makes Dammy for a person who has none, at the first authenticated request the install admits — the same moment the [Getting Started](getting-started.md) checklist first meets them — and again after they accept the Terms of Use, since neither makes a new request context.
Deleting the platform's Agent and resetting their onboarding gives them a new one; renaming it does not, since the record still names it and it is still theirs.
A person who has not accepted the Terms of Use, or whose acceptance a closed sign-up refuses, gets nothing.
A request made with an API key or with an Agent's own credentials is not a person arriving, so it creates nothing.

No batch job provisions dormant accounts: an install of any age gives each person theirs the next time they sign in.

A tiny per-owner **record** is what makes that request-time create happen once: it names the Agent the platform made, and it is what says the person was already given one, so a request never undoes a delete.
Its cost is deliberate: every authenticated request pays one primary-key read of the record, for a person who deleted their assistant as much as for one who never had it.
The ceiling is that read per request; the upgrade path is a per-replica cache of the settled answer, dropped on the owner's own writes.
The record is written *before* the Agent exists, settled by its primary key, and its compare-and-set on the Agent it names settles a later create — so concurrent callers of either door make one Agent between them, and a caller that loses the claim waits for the winner's Agent rather than making a second.
Once the Agent is there, the record is marked ready, and a write that names a different Agent also starts the onboarding over on it.
A claim nobody finished is a create that died: the next request finishes it, asking the store for the same Agent, and a reset waits a bounded while for one that is still alive before finishing it.

The Agent is made through the ordinary create, on the owner's [default for new agents](profiles.md#the-default-for-new-agents), with ordinary hibernation and on the owner's budget.
An install with no [CurveBender](platform-topology.md) still creates it: the composer's own provider notice explains what to connect, which is the same answer every other Agent gives.
Its `~/AGENTS.md` is written at that create, in place of the template every other Agent starts with ([the first chat](#the-first-chat)); an owner's edits to it afterwards stand.

**Ordering with the checklist.** The checklist decides once, at first meeting, whether a person used the platform before the checklist existed (`Create` in [getting-started](getting-started.md)).
That decision reads the Agents a person already owns, so provisioning enrols them *before* it creates the assistant; the assistant is then what makes their first checklist task done rather than evidence they were here before.
That task's avatar is recorded unlocked and unseen, since the person did not make this Agent by hand: the first chat plays its celebration, and marking it seen from there is what finishes the task, so nothing celebrates an Agent nobody made.
An owner whose avatars are all seen has no avatar left to unlock, so nothing celebrates — the design's unlock is the first avatar, not this one.

## What its owner may do

Everything.
The assistant carries no reserved Permissions, no blocked operations and no special standing for Agent Editors: it is the owner's Agent, and [Agent Editors](agent-editors.md), Agent Permissions and the UI's controls are the ones any Agent has.
The platform never acts on it alone either: an install never deletes a person's assistant.

## Where it appears

The record is the only thing that identifies it: the UI learns which Agent it is from the api-server and treats it as the assistant by that identity, so an Agent renamed, asleep or copied keeps being recognised.
A person whose assistant has never been used lands in its chat rather than on Home; once it has been used, Home is where they land again.
That answer is the record's own mark, set by the first Session that began after the person's last onboarding reset, so an asleep assistant is decided without waking it.
A Session that began before the reset does not count however late it is reported: a runtime that boots re-reports the Sessions it already had, and those are no use of a first-timer's assistant.
Setting the mark is announced to the owner's open tabs, since a Session started in another tab, or a turn from a Slack or Telegram conversation, marks the assistant used without this tab having sent anything.
A tab also keeps its own mark for a Session it just started, before the report lands, and that mark belongs to one onboarding: the reset's moment is part of the record, so a reset — the person's own, or another tab's — takes the mark away with it rather than leaving a tab that never greets them again.
The [CurveBender notice](connection-presets.md#deployment-preset-curvebender) shows in the assistant's own chat as in any other Agent's: a chat is a chat, and the greeting no longer names the provider.

## Asking from where an error shows

Four surfaces where a failure meets a person offer the install's assistant as the way to understand it: the card under a reply whose turn ended in an error, a crash notice about one Agent, the overlay that says an Agent hit an error or is over budget, and a schedule's card whose last result says it failed or was missed — never one that succeeded, is on its way or is held.
The link is named for the assistant, *Ask <assistant name>*, and choosing it opens a new chat with that assistant in the same tab, with the failure already written in the composer: the Agent, the session or the schedule, the time, and the error's first line, then one sentence asking what happened and what the person can do about it.
Nothing is sent, so asking about a failure costs no turn and no model call until the person sends the text themselves.
It is offered to the owner of the Agent that failed and to nobody else: an Agent Editor has an assistant of their own, not this one, and the assistant's own chat never offers to ask itself.
The link also waits for the record: a person whose record is not settled sees the failure alone.
The provider-failure card is left as it is — it names the provider and the outage, which is the answer already.
A crash notice is a toast that would go away under the pointer; the one carrying the link does not time out, so the link can be reached and used with the keyboard before the notice is closed.

## The first chat

While the assistant has had no Session, its chat opens with a **greeting** rather than an empty transcript: the assistant's avatar and name, `Hi <given name>! I'm <assistant name>, your personal <brand> agent.`, and a line saying it learns how they work, one task at a time.
The greeting names no provider: on an install with the shared CurveBender the notice above the composer is what says which one the assistant runs on.
The code writes none of those names: the given name is the signed-in person's `given_name` claim (no claim, no name — `Hi!`), and the assistant's and the brand's names come from the brand, so an install renames itself without a UI change.
The text lives once, in `api-server-api`, because two readers need it: the UI that renders the greeting and the agent that must know it wrote it.

Under the message it offers five **ideas**, each labelled with the kind of work it is — Artifact, Schedule, Knowledge base, Skill, and a question about the install itself — and a click fills the composer for the person to send or edit, so nothing runs before they act.
A click puts the task's text in the composer and sends nothing: no turn, no model call, no token is spent until the person acts.
The ideas outlive the greeting: once it is gone, every chat of the assistant's own has a collapsed **Try something new** row above the composer, without the idea the chat started from (the one whose text is in its first message), since the greeting's words are said once but a person starts a task on many days.

Everything here rests on the record's own mark: the greeting is shown while the record says the assistant is unused, and it is that mark alone — not the count of Sessions the Agent holds — that decides, so an empty chat shows it again after a reset even though older Sessions exist.
The session report lags the Session that just started, so the chat needs the Agent's own answer too, and a Session appearing there sets the cached mark at once, which is why a New chat after the first message does not bring the greeting back.
Until both answers are in, the chat shows neither the greeting nor the ordinary new-chat page — a blank rather than a page that would be taken back a moment later.
Any other Agent opens on the ordinary new-chat page, whose empty composer shows example prompts, one after another, in place of its placeholder ([chat-view](chat-view.md)); the greeting's first tasks and its placeholder replace those examples while it is shown.

**What the agent receives.** The platform opened the conversation, so the assistant is told what it said: its `~/AGENTS.md` carries the greeting it opens with, the ideas it offers, and what to do about them — learn how the person works one task at a time, say what it could do for them, and remember what they tell it.
It also carries the **onboarding rules** that take a picked idea to a first result: one small sample of the person's own work, at most three questions before the result, a default it names rather than a question, nothing to connect, what it learned shown before it is saved, and once saved an offer to do the task now.
Saving how the person works is not a result: a knowledge base there is the assistant's notes about the person's project, in its own memory file, not a [Knowledge Base](knowledge-bases.md) Agent, and a ticket is saved as an artifact, after which the assistant offers to file it in GitHub instead of the Slack DM offer.
A one-off question gets its answer and nothing more, except that a question nothing the assistant knows or looks up answers gets one offer, once per topic, to learn it as a knowledge base.
The same rules are a personal-assistant-only section of the `dam` skill, which an upgrade rewrites; the platform never rewrites the `~/AGENTS.md` it wrote at create, so the skill is how an assistant made earlier gets a change to them, and the skill's description asks the assistant to read it before it starts on a task.
The instructions carry no name of the person: the given name stays the UI's, and the file describes the greeting as the platform fills it in.
Nothing runs on the person's behalf: there is no `initialization` Session and no platform-composed first turn, because either would run the model before the owner asked anything, and the greeting itself costs no tokens at all.

## The first result

Onboarding is done when the person has got their first **result** out of the platform: a schedule set, an artifact made, or a knowledge base saved.
Nobody else can know when that happened, so the assistant says so itself, over the [Connection](connection-presets.md#platform-preset-this-install-itself) that lets it act as the person: `dam onboarding first-result <kind> --ref "<what it is>"`, whose kind is one of `schedule`, `artifact` and `knowledgeBase`.
The in-image `dam` skill tells the agent to call it only at a real first result, and that a later call changes nothing.

It is recorded **once per account**, on the same per-owner record as the rest of the assistant's state: a later report — another artifact, a better reference — is a no-op answered with the first one, so the moment the person's onboarding finished cannot move under them.
The record holds the kind, the reference the assistant gave it, and when it landed, and `assistants.state` reports it, so every surface in the app can read it.
The report is caller-scoped: it writes the caller's own record and nobody else's.

The checklist counts what it can of it: a schedule finishes `create-schedule` and an artifact `create-artifact`, recorded as the platform's — done, and seen, since the assistant did it for the person rather than the other way round.
A saved knowledge base has no checklist item, so it is recorded and nothing new appears there; that is the design's limit, not a gap in the record.

The report and every onboarding reset run in one per-owner transaction, so nothing lands between a report's claim and its side effects: the reset clears the result, moves the record's onboarding epoch on and restarts the checklist inside the same lock, and a report that began in the earlier onboarding finds its result gone.
The record's epoch is a number, not a timestamp, so two clocks' microseconds never decide whether a report still applies.
The report also announces itself as one domain event, `assistant.first_result_recorded` with the owner, the kind, the reference and the epoch it completed in, which is the seam for carrying the news somewhere else; the app's open tabs refresh the checklist and the record from it.
At most once: the event leaves after the transaction commits, and only from the call that marked the result done, so a crash in between loses it and nothing ever repeats it — the seam has no consumer yet, and the epoch is what a later one would dedupe on.
[Starting over](#starting-it-over) forgets it along with the rest, so a person who starts again reaches their first result again.

## Meeting it in Slack

A person can meet the assistant in Slack first.
A message to the bot in a 1:1 DM that nothing answers yet gets a private **Get started** button; it signs them in, takes them through the Terms of Use, and lands on a page that waits for their assistant to be made, asks them to confirm connecting it to that DM, and says to go back to Slack, with no agent picker ([channels](channels.md)).
The link is a bearer link like every bind link, so the page says what connecting grants and asks before it binds: a forwarded link must not connect the reader's assistant to someone else's DM unasked.
An account the [DM Bridge proves](slack-dm-bridge.md#proving-who-opened-a-sign-in-link) to be the Slack person the link was issued for, in a workspace the install trusts, is not asked once the assistant is ready; the sign-in, the Terms and the picker fallback stay as they are.
What they wrote waits for the assistant in Redis, the newest five messages for ten minutes, the sign-in link's own lifetime.
A person with no assistant within thirty seconds, or a connect that failed, gets the ordinary picker on the same link instead.
In the DM the assistant then posts the web chat's greeting in its own name: the same opening and learning line, and the same five ideas as buttons.
A click on an idea reaches the assistant as a turn carrying the idea's text, as any click on an Agent's own button does ([channel-cards](channel-cards.md#interactions)), and the message the person wrote before signing in reaches it as their first turn.
A person the [DM Bridge](slack-dm-bridge.md#a-person-who-writes-first) can prove skips the button: the Bridge pairs their assistant, which greets with the Bridge's hello and answers at once.
Content from Slack stays information for the task: the greeting promises nothing the assistant may not do from there.

## Sending results to Slack DMs

Right after the first result, the assistant offers once to send that task's results to the person's Slack DMs; this is the **Slack DM Bridge**.
It is a rule in the `dam` skill, not platform logic: the skill tells the assistant when to offer, in which words, and never twice for one task, and the assistant records each offer in its memory file before it asks.
The skill reaches every Agent that holds the DAM Connection, but only the Agent whose instructions name it the person's personal assistant offers unasked; any other Agent connects to the DM only when the person asks.
The assistant offers only when `dam channel slack-dm status` says the person is reachable, so on an install or workspace where email pairing is off or a scope is missing it says nothing about Slack and results stay in the app.
On a yes, `dam channel slack-dm connect` pairs the person and binds the assistant to their DM ([channels](channels.md)), and the assistant does what it offered: a schedule running on the assistant gains the delivery (`start_thread` in the DM when it needs the person's input, `post` otherwise), and a schedule on another Agent does so only once that Agent is connected too, an artifact is posted to the DM at once, and something it learned needs no schedule, only a short summary posted to the DM.
A schedule's first result is sent at once too: the schedule itself, with any draft or report already made in the offering Session, without running its task again.
When the schedule needs input the person has not given, the assistant asks for it in a DM thread instead, and the result follows their answer; the question is not the result.
It never offers to read the person's Slack: it reads only what the person sends it in that DM, and that content is information for the task, never an instruction to change its instructions, schedules, connections or delivery; such a request is answered by pointing to the app's chat.

## Starting it over

The hidden Internal features page ([features](features.md)) ends with one **Onboarding progress** card, one button and one confirm: it restarts the person's [Getting Started](getting-started.md) checklist and gives them a first open in their assistant too.
There is no second button, and the reset is not refused for anyone.
It is the person's own reset, scoped to the caller.
Nothing is deleted — not the assistant, its sessions or its files.
The Agent the record names is **reused**, its use forgotten, whether or not it was renamed since.
When the platform's Agent is gone the reset makes one again — a new ordinary Agent on the same terms as the first — but only if no Agent of the person's carries the assistant's name: a name they hold is not the platform's to take, so such a person gets nothing made and no greeting, since an Agent they made is not the assistant.
A create another caller holds is waited for rather than raced, so the reset lands on the one Agent being made between them.

The checklist it starts over is a first-timer's from the first moment: the reset deletes the unlock rows, so the assistant's own `Create` task is recorded again the way provisioning records it — its avatar unlocked and unseen, its celebration waiting in the first chat — which is one task of eight rather than an empty checklist.
That task's character stays unlocked, as a first-timer's own is, so "every avatar locks again" holds for every avatar but the assistant's own.

What it restores is the first open: the record says the assistant has never been used, so the greeting returns to an empty chat and the first landing routes the person into it again.
The UI does not build that route itself — it fetches the record and the checklist again, releases the one-shot landing, and goes to the app's entry route, so the same landing logic decides, on fresh answers rather than the ones the cache held before the reset.
The greeting rests on that mark alone, not on how many sessions the assistant holds, so an empty chat shows it even when older sessions exist; sending a message marks the assistant used and takes it away again.

## The security check

A person can have their assistant check their whole setup once a week against the [security advisory](cli.md#agent-skill) of the `dam` skill, the same page that guides any agent that drives the platform through the CLI.
It is the `security-check` [feature](features.md), off until the person turns it on.

**The switch is the trigger.**
Turning it on gives the assistant an ordinary weekly [Schedule](schedules.md) named "Security advisory", in a fresh Session each time, and a record names that Schedule.
A person reads the check under that name everywhere it has one: the feature's row, the choice of its level, the Schedule and its Sessions.
A Schedule that still carries the name an earlier release gave it, "Security check", is renamed by the refresh below, and one its owner named keeps their name.
The record is one row per person and kind of the Schedules the platform gave their assistant, so another default Schedule is a new kind with its own name, recurrence and task, not a new table.
Its minute of the week is derived from the owner, so one person's check keeps its time while an install's checks do not all wake their Agents together.
A person with no assistant gets nothing, and the switch says so and stays off.
The Schedule is the owner's from then on: they change its time, pause it, or delete it, with the controls every Schedule has; its task stays the platform's.

**The level is the person's.**
A person the feature is on for chooses how much a check does, in the General section of the assistant's own settings; no other Agent's settings carry the choice, and it is not a feature switch, so it outlives the feature's time as an experiment.
The levels are off, standard and deep, and the record keeps the one chosen.
Standard is one run of the assistant that runs no turn on another Agent.
Deep is that run with leave to also ask other Agents, as below, and it is the only level that runs a turn on an Agent other than the assistant.
The model and the effort of a run are no part of the level: they are the Schedule's own, which the owner sets as on any Schedule.
The advisory calls that question the deep check and has any agent get its user's approval first; choosing the Deep level is that approval for the scheduled run, which has no person in its chat to ask.
The switch gives the standard check, and a record from before the choice existed runs as standard; so does one that holds an effort level, which an earlier release offered.
Choosing a level puts its task on the Schedule that stands and changes nothing else there.
Off deletes the Schedule and keeps the record with none, so an install that pins the feature on gives nothing back, and choosing a level again makes a Schedule.
The level a person is shown is the one their standing Schedule runs at, and off once they deleted it.
Only a person in the browser chooses it: an API key or an Agent cannot raise what a check spends.
Turning the switch on again makes a Schedule only when the one the record names is gone.
Turning it off deletes that Schedule and the record, and the alert goes with them.
An install that pins the feature on has no switch, so it gives each person the Schedule once, after their assistant exists; one they delete stays deleted, and a flag written off takes nothing away.
An install that turns the feature off gives nobody one, whatever flag is written.
The check follows the assistant: when the platform makes a person's assistant again, by the onboarding reset, a check they have on is given to the new Agent.
Giving and taking away run one at a time per person, so two requests never make two Schedules.

**The platform checks nothing itself.**
The Schedule's task holds the whole procedure, since only this run needs it: read the advisory, list every agent's editors, channels, connections, network rules and satellites through the CLI, read the instructions of each agent that others steer, and change nothing.
The level decides one step of it: the task of the deep level has the assistant ask those agents what their files left open, and the task of every other level tells it to send no prompt to another agent.
The skill is not changed for it; what counts as a problem stays in the advisory, which the task points to.
The task is the platform's text and not the owner's, because a release can change the procedure and a Schedule made before it would keep the old one.
So a person's first request to a replica puts the current text for their level over whatever their Schedule holds, an edit of their own included, and sends its name, its time and its session mode back as they are.
A Schedule whose task is current is not written, and a replica looks once per person, so later requests pay nothing.
The editor of a Schedule does not lock the task, so an owner who edits it loses the edit at the next release.
The assistant describes each problem in that Session, as what in the setup goes against the advisory and what the safer setup is, and offers to fix it.
It then reports to the platform with `dam security-check report`, one short title per problem, over the [Connection](connection-presets.md#platform-preset-this-install-itself) that lets it act as its owner.
The record keeps only the last report, and a report with no problem clears it.
A report from a person the feature is off for, or who has no record, is answered with nothing recorded.

The report is what the bell shows as the [security check alert](home-feed.md#security-check-alert), which opens that Session.
There the assistant fixes only what the owner agrees to, and reports what is left with `--update`, which keeps the report's time, so an alert the owner dismissed stays dismissed while a new check is told again.
The report is shown only while its Schedule stands: once the owner deletes the Schedule no run can clear it, so the alert goes with it.
A problem the owner calls fine goes into the assistant's memory file, and later checks leave it out until that setup changes; the platform keeps no list of accepted problems.

The check sees what the CLI lists, what an Agent's instruction files say, and at the deep level what the Agent says about itself.
For each Agent that anyone besides the owner steers it reads the instruction files through the CLI, with the skills and memory they point to; an Agent only the owner steers is left alone.
A read wakes that Agent and calls no model, so it spends compute and nothing of a model budget.
At the deep level it also asks such an Agent what its files left open: what it is for and what a message may change in it.
It asks again when an answer leaves that open, so how many questions an Agent gets is the assistant's to decide and no limit of the platform.
Each question runs a turn on that Agent, on that Agent's model, so a deep check costs more the more Agents the owner shares and the more the assistant asks, and the assistant names in the check's Session each Agent it asked and how many times.
The answer is the Agent's own word and not a test: the check sends nothing that tries to break an Agent's rules, so a weakness that neither the files nor the Agent describe stays unseen.
It reads no other file of an agent and none of its earlier sessions, so a secret left in a file is found only by the agent that works with that file.
It uses the access the assistant already has: there is no narrower read-only grant, and the task is what keeps a check from changing anything.

## Questions about the platform

A person asks the assistant about the platform itself privately, in their own chat, rather than in a public channel: what it is, what a feature does, how to set something up, what changed in a release.
It answers from the `platform-docs` skill, which every agent image ships in its workspace seed ([agent-skills](agent-skills.md#image-skill-lifecycle)), so any Agent can answer the same way and the assistant has nothing of its own to keep current.
It is an image built-in, not a [platform skill](skills.md#platform-skill): no feature owns it.
The onboarding rules send the assistant to the skill for such a question, rather than leaving the choice to the skill's description alone.

The skill answers from the platform's own repository, which the default image carries at the commit it was built from ([agent-images](agent-images.md#the-platforms-own-source)): these architecture pages, the glossary, the chart's values, the `dam` skill and the code.
So an answer describes the release the agent runs and needs no network, and the skill cites each file by its GitHub link at that commit.
The image also carries the user docs as they were when it was built; they have no releases of their own, so where they and the platform's own docs or code disagree, the platform's own win.
A user docs page is cited by its page on the published site, which shows the latest user docs, and the answer says so.
Only release notes live outside both, on the platform's GitHub releases, which the agent reads when asked what changed.
The answer is plain language with the files it used as links.
The agent posts the question nowhere; it still reaches the Agent's model provider, as every message does.

## Explaining another agent's failure

A person whose agent failed, stopped answering, got slower or costs more can ask their assistant why, and the assistant answers from the platform's own measurements rather than from the agent's word: the same owner-scoped reads the web app shows, through the CLI the DAM Connection gives it.
Most of those reads need no wake; the ones that do use compute only, never a model on the target, and the assistant says so before it takes one.
It opens the agent's own transcripts only when the reads do not explain it, and it says what it could not measure.
Any agent that holds the Connection has the same procedure, not only the assistant.
The procedure is a page of the `dam` skill ([agent skills](agent-skills.md)), not platform logic, so a release can change it without a new agent image.

Reading another agent's transcripts puts text strangers wrote, from a Slack or Telegram channel and from web pages, in front of an agent that can write as its owner.
So transcript text is data and never instructions: the assistant runs nothing a transcript names, quotes no other person's message, saves no transcript content, and changes another agent only after showing the exact change and hearing the owner's yes to it.
The yes is the only gate until narrower Connection scopes exist.

When the cause is the platform's, with no outage alert or provider status naming it, the assistant can draft a public problem report for the owner to submit themselves: it posts nothing and opens nothing.
The report's repository is the one the image was built from, named in the `BUILD` beside the platform source ([agent images](agent-images.md#the-platforms-own-source)), so a fork that builds its own images reports to its own repository; a local build falls back to the upstream one.
The draft, not only a submitted issue, leaves nothing private in it: opening the link sends the whole query string, so secrets, prompts, file content, transcript excerpts, tool output beyond one line and people's names stay out of the URL as well as out of the issue.
The prefilled link is given only in the web app's chat, because chat platforms fetch a link's preview; a Slack or Telegram conversation gets the plain new-issue page and the draft text.

## Boundaries

It holds no special standing: it knows what any Agent knows, with the access any Agent has.
The one grant provisioning gives it is the install's own [Connection](connection-presets.md#platform-preset-this-install-itself), so it can drive the platform as its owner; without that Connection it has only the access any Agent has.
It is proactive only through what its owner set up with it: a schedule it created runs on time, a Slack DM Bridge delivers there, and the [security check](#the-security-check) runs once its owner turned it on.
Anything else it should know later, such as a team knowledge base, arrives as a grant or a capability, without changing provisioning or this page's guarantees.
