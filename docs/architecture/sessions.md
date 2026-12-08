# Sessions

Last verified: 2026-12-02

A **Session** is one conversation with an agent's harness, with its own lifecycle and metadata.
agent-runtime serves every Session inside the agent's machine: it runs the harness processes, decides when each prompt reaches the harness, and keeps the log viewers read.
A Session is a chat, a terminal or a shell, and the UI, the CLI and the channels all reach it through the same relays.

## How it works

### Harness Leases

agent-runtime holds one harness process, a **Harness Lease**, per harness and per set of process-scoped [session settings](harness-config.md#the-session-pair-and-its-settings).
Every Session of that harness with those settings shares it, whatever model each turn runs on.
A lease router sends each frame to its lease by the Session id the frame carries, so channels attach concurrently.
The runtime keeps each Session's harness, model and settings in its session metadata, so a load after a restart routes back to the same lease.

A lease outlives connections.
The default harness's lease starts with the runtime, any other on the first frame for it, and a lease that held no Session for a while shuts down.
A provider env change restarts the leases, and a model catalog change only the leases whose models changed.
Each restart waits until the work allows it ([agent-processes](agent-processes.md#restarts-wait-for-kept-work)).

### Models

Every model call goes through the [Model Router](harness-config.md#the-model-router) by the Session's model name, which is a choice per turn.
A model change applies to the next turn, and a setting change moves the next turn to the matching lease.
A Session is either **on the default** of its kind (chat, channel or scheduled) or on its **own choice**.
Before each turn of a Session on the default, the runtime applies the newest default of that kind, when it runs on the Session's harness.

A run never stops for lack of a model: the runtime resolves one through one ordered rule.
The Session's own model serves while its provider is still granted.
Else the kind's default serves, else a model from the catalog of the granted providers.
A prompt that nothing can serve waits briefly, since a provider may still arrive after a boot, and is then refused for lack of a provider.
A model never changes in the middle of a turn.

### The Session log

Each Session is an append-only log, the **Session Transcript**, held in memory over the Session's **Replay Log** file.
New entries fan out to every engaged connection.
A load reads the newest tail, and older pages reach the first message ([session-loading](session-loading.md)).

An image may declare a **session-history provider**, which fills the log from the harness's own store with no harness process running.
It may also declare a **session-cut provider**, which cuts a stored conversation in place.

The runtime also keeps who did what in a Session ([agent editors](agent-editors.md#who-did-what)).
The api-server's relay stamps each prompt with its **Sender**, and the runtime records it with the prompt; the harness never sees it.
The first Sender is the Session's **Session Starter**.

### Rewind, fork and take-back

A user can take an earlier message of an idle chat Session, edit it, and **rewind** the conversation to it or **fork** a new one from it.
On a harness with a session-cut provider, a rewind cuts in place and resets the Session under the same id.
Otherwise the harness copies the Session up to that message; a rewind gives the copy the original's place and deletes the original, while a fork keeps both.
Files the agent changed stay changed.
A **take-back** rewinds with no edit: pressing Escape in an empty input takes back the newest message the agent has not answered, and its text returns to the input.
The runtime refuses all of these while a turn, a queued prompt or an agent request is pending, and for Sessions a Schedule or a channel holds.

A **follow-up chat** is a chat Session that starts from a finished sub-agent's prompt and result, which the harness gets once.

## Prompt delivery

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/sessions-prompt-delivery.dark.svg">
  <img src="../diagrams/sessions-prompt-delivery.light.svg" alt="The chat sends a prompt with its id through the api-server to agent-runtime's prompt scheduler, which reports it accepted, then either starts it as the next turn or steers it into the running turn, and reports the end of the turn">
</picture>

A Session runs one turn at a time, and the runtime's prompt scheduler is the only place a prompt waits.
A prompt the Session cannot take yet is **queued**, and started the moment it can.
The scheduler reports each prompt's fate to its sender: **accepted**, **queued**, **started**, or **steered** (steps 3 to 7).
The queue belongs to the conversation, not to the connection that sent it: every viewer sees it and can edit or remove a prompt until it starts.
A prompt never waits for a reader, so an accepted prompt runs, and its answer lands in the log, after its sender leaves.

A harness that can **steer** takes a prompt into the turn it is running.
The steer waits for a **steer point**, right after the agent's tool calls finish, so no reply is cut off.
Prompts waiting together go as one batch, and a turn that ends first starts them as the next turn.
A steer keeps its prompts in the queue as **steering**, and nobody can change them.
A harness steers either **natively** or by **interrupt and continue**.
The second cancels the turn at a steer point and sends the messages as a continued prompt, still one turn to every client.
Scheduled fires, Invocation outcomes and CLI runs always queue.

### The runtime decides delivery

Watching for content cannot tell "waiting behind a running turn" from "never arrived", so the runtime reports delivery and a client fails a prompt only on evidence.
A prompt with no acceptance within a short wait never arrived, and the chat says so.
A queued prompt is never failed for waiting, however long the turn ahead runs.
A prompt the scheduler drops is recorded as **undelivered** in a durable record on the machine, and every load hands it back to send again or delete.
Recovery is always a send the user starts, because an automatic resend cannot know whether the agent saw the prompt and could run it twice.

An agent that is alive but stuck emits nothing, like one thinking hard, so silence after acceptance fails nothing.
The chat states the silence instead: how long nothing came, and what the agent is waiting on.

### Messages between Sessions

An agent can send a message from one of its Sessions into another, such as from a Slack thread into the Session working on that change.
It reaches only the calling agent's own Sessions, and travels as an [event](runtime-delivery.md).
The platform resolves the sending Session itself rather than trusting the caller.
A message that fails or expires comes back to its sender as a notice.

### Surviving a crash

The harness and its tools share the machine's memory, so agent-runtime kills the largest tool process when memory runs low, sparing the harnesses.
A turn the harness took that dies anyway resumes on its own at the next boot, with a notice to pick the task back up.
A scheduled Session the harness never stored runs its prompt again in a fresh Session of the same Schedule.

### When a Session closes

When a Session goes idle, with no engaged connection, nothing running or queued and no request pending, the runtime closes it in the harness.
Background work the Session reports holds the close back ([agent-processes](agent-processes.md)).
So does an **Autonomous Turn**: a turn the harness runs on its own after answering the prompt, which the harness reports.
A permission request the agent sends with nobody watching is reported to the api-server at once, so the owner can answer it from Home or Slack ([home-feed](home-feed.md)).

## Terminal and shell Sessions

A terminal Session runs the harness's terminal entrypoint in a terminal device, for one viewer at a time.
A **shell** Session runs the agent user's login shell instead, with the env a terminal on the default harness gets.
Only the agent's owner may open a terminal or a shell.
There is no shared log: reattaching while the terminal lives replays its scrollback, and the harness's own store is the only durable record.
A detached terminal is reaped once its harness has gone quiet and no reported background work runs, so a running build survives switching away.
A viewer whose connection drops reconnects by itself, but never wakes the agent or resets the Session.

SSH connections carry no Session at all; they matter here only because an open one keeps the agent awake ([agent-lifecycle](agent-lifecycle.md#hibernate)).

## Guarantees

- A Session runs one turn at a time, and the prompt scheduler is the only place a prompt waits.
- An accepted prompt runs whether or not its sender is still connected.
- A queued prompt is never failed for waiting.
- The platform never resends a prompt on its own; recovery is a send the user starts.
- A model never changes in the middle of a turn, and a prompt never runs on a substitute model the harness refused.
- An agent reaches only its own Sessions with a Session message, and the platform resolves the sender.
- A reconnecting terminal never wakes the agent or resets its Session.

## Related

- [harness-config](harness-config.md): session settings, the Model Router and the model catalog.
- [agent-processes](agent-processes.md): background work and what holds a Session open.
- [agent-lifecycle](agent-lifecycle.md): which Session signals keep an agent awake.
- [channel-turns](channel-turns.md): how a channel delivers a turn.
- [schedules](schedules.md): the Sessions a Schedule fire opens.
- [persistence](persistence.md): what the runtime keeps on the machine's disk.
