# Sessions

Last verified: 2026-12-18

A **Session** is one conversation with an agent's harness, with its own lifecycle and metadata.
agent-runtime serves every Session inside the agent's machine: it runs the harness processes, decides when each prompt reaches the harness, and keeps the log viewers read.
The UI, the CLI and the channels all reach a Session through the same relays.

## How it works

### The Session Controller and its leases

One **Session Controller** per agent owns every Session's data: its state, its log in memory, its Replay Log and the prompts that wait.
Below it, agent-runtime holds one harness process, a **Harness Lease**, per harness and per set of process-scoped [session settings](harness-config.md#the-session-pair-and-its-settings).
A lease is a pipe to that process: it runs turns and reports what its harness holds, and keeps no Session data.
A lease router sends each frame to its lease by the Session id it carries.
The session metadata, which a client's resume never rewrites, routes a Session back to the same lease after a restart.

A Session is Unknown, Loading, Ready, Rewriting or Deleted, and only loading brings it into memory; each lease has it closed, opening or open in its harness.
A lease starts on the first frame for it, and one that held no Session for a while shuts down.
A provider env or model catalog change restarts the leases it touches, each when the work allows it ([agent-processes](agent-processes.md#restarts-wait-for-kept-work)).

### Models

Every model call goes through the [Model Router](harness-config.md#the-model-router) by the Session's model name, a choice per turn.
A model change applies to the next turn, and a setting change moves the Session to the matching lease, its waiting prompts with it.
A Session is either **on the default** of its kind (chat, channel or scheduled), whose newest value applies before each turn, or on its **own choice**.

A run never stops for lack of a model.
The Session's own model serves while its provider is granted, else the kind's default, else a model from the granted providers' catalog.
A prompt that nothing can serve waits briefly, since a provider may still arrive after a boot, and is then refused.
A model never changes in the middle of a turn.

### The Session log

Each Session is an append-only log, the **Session Transcript**, held in memory over the Session's **Replay Log** file, one transcript per agent for all leases.
New entries fan out to every engaged connection, and a client catches up by the Address of its last line ([session-loading](session-loading.md)).

An image may declare a **session-history provider**, which fills the log from the harness's own store, and a **session-cut provider**, which cuts a stored conversation in place.

The runtime also keeps who did what in a Session ([agent editors](agent-editors.md#who-did-what)).
The api-server's relay stamps each prompt with its **Sender**, and the runtime records it with the prompt; the harness never sees it.
The first Sender is the Session's **Session Starter**.
A [Page Conversation](page-conversations.md) takes a prompt, a steer or a queue edit only from the owner that its key names.
The session list reports when each Sender last sent a prompt.
A search by name keeps the Sessions whose title contains the text.

### Rewind, fork and take-back

A user can edit an earlier message of an idle chat Session and **rewind** the conversation to it or **fork** a new one from it.
A session-cut provider cuts in place under the same id; otherwise the harness copies the Session up to that message, and a rewind replaces the original with the copy.
Files the agent changed stay changed.
A **take-back** rewinds with no edit: it takes back the newest message the agent has not answered, and its text returns to the input.
None of these runs while work is pending, or on a Session a Schedule, a channel or a [page](interactive-pages.md) holds.

A **follow-up chat** is a chat Session that starts from a finished sub-agent's prompt and result, which the harness gets once.

## Prompt delivery

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/sessions-prompt-delivery.dark.svg">
  <img src="../diagrams/sessions-prompt-delivery.light.svg" alt="The chat sends a prompt with its id through the api-server to agent-runtime's prompt scheduler, which reports it accepted, then either starts it as the next turn or steers it into the running turn, and reports the end of the turn">
</picture>

A Session runs one turn at a time, and its waiting prompts live in the Session Controller, the only place a prompt waits.
A prompt the Session cannot take yet is **queued**, and started the moment it can.
The runtime reports each prompt's fate to its sender: **accepted**, **queued**, **started**, or **steered**.
Every viewer sees the queue at the bottom of the chat and can edit or remove a prompt waiting behind another.
An accepted prompt runs after its sender leaves.

The controller logs each prompt when it accepts it, and each edit, removal or drop after.
Its message enters the conversation where its turn starts or its steer lands.
So the queue outlives a move to another lease and a restart, after which the waiting prompts run.

A harness that can **steer** takes a prompt into its running turn at a **steer point**, right after the agent's tools finish.
Prompts waiting together go as one batch, and a turn that ends first starts them as the next turn.
A harness steers **natively** or by **interrupt and continue**, which cancels the turn at a steer point and continues it with the messages, still one turn to every client.
Scheduled fires and CLI runs always queue.

### The runtime decides delivery

Watching for content cannot tell "waiting behind a running turn" from "never arrived", so the runtime reports delivery and a client fails a prompt only on evidence.
A prompt with no acceptance within a short wait never arrived, and the chat says so; a queued prompt is never failed for waiting.
The chat keeps each send as a **Send Record** under its prompt id until the runtime confirms it, and after a reload sends an unconfirmed one again.
The runtime answers a prompt id it already holds as a duplicate, so a prompt never runs twice.
A prompt the runtime drops is recorded as **undelivered** and stays at the bottom of the chat, to send again or delete.

An agent that is alive but stuck emits nothing, like one thinking hard, so silence after acceptance fails nothing.
The chat states the silence instead: how long nothing came, and what the agent is waiting on.

### Failed turns

A Session is **failed** when its last turn ended with an error: the harness failed, died or refused the prompt, or no model could serve it.
A cancelled turn is not failed.
The mark clears when the next turn starts, an Autonomous Turn too, not when someone opens the Session.
A prompt refused while another turn runs leaves the mark alone.

### Messages between Sessions

An agent, or whoever may prompt it, sends a message from one of its Sessions into another with `dam session send`, as an [event](runtime-delivery.md).
It names its sender only when that is one of the agent's Sessions; a message that fails or expires returns there as a notice.

### Surviving a crash

The harness and its tools share the machine's memory, so agent-runtime kills the largest tool process when memory runs low, sparing the harnesses.
A turn the harness took that dies anyway resumes on its own at the next boot, with a notice to pick the task back up.
A scheduled Session the harness never stored runs its prompt again in a fresh Session of the same Schedule.

### When a Session closes

When a Session goes idle, with no engaged connection, nothing running or queued and no request pending, the runtime closes it in the harness; its log stays in memory.
Background work the Session reports holds the close back ([agent-processes](agent-processes.md)).
So does an **Autonomous Turn**: a turn the harness runs on its own after answering the prompt, which the harness reports.
A permission request the agent sends with nobody watching is reported to the api-server at once, so the owner can answer it from Home or Slack ([home-feed](home-feed.md)).

## Sessions from the removed terminal

No Session runs in a terminal device: the platform offers no terminal and no shell into the machine.
At start, the runtime turns each Session an earlier web terminal left behind into a chat, once.
One whose harness took the Session id keeps it.
One whose harness chose its own id, named in a pin file or a log's first line, moves to that id, where the harness loads it.
A shell, or a Session with no conversation to load, retires like a deleted Session.
A moved Session's old id finds nothing, and its earlier spend stays under that id.

## Guarantees

- A Session runs one turn at a time, and the Session Controller is the only place a prompt waits.
- An accepted prompt runs whether or not its sender is still connected, and a move or a restart keeps it.
- A queued prompt is never failed for waiting, and shows at the bottom of the chat until it enters the conversation.
- A prompt never runs twice: a resend carries its prompt id, and the runtime ignores one it already holds.
- A model never changes in the middle of a turn, and a prompt never runs on a substitute model the harness refused.
- A Session message goes only into a Session of the Agent it names.

## Related

- [harness-config](harness-config.md): session settings, the Model Router and the model catalog.
- [agent-processes](agent-processes.md): background work and what holds a Session open.
- [agent-lifecycle](agent-lifecycle.md): which Session signals keep an agent awake.
- [channel-turns](channel-turns.md): how a channel delivers a turn.
- [schedules](schedules.md): the Sessions a Schedule fire opens.
- [persistence](persistence.md): what the runtime keeps on the machine's disk.
