# Schedules

Last verified: 2026-12-02

A **Schedule** is a task attached to an Agent that fires on its own: a recurrence or a single moment, and a task prompt.
A recurring Schedule may carry a **Precheck**, a shell command that decides each occurrence before any model wakes.
Schedules are the one way work starts on an Agent with nobody watching, so they arm each occurrence durably and wake a sleeping Agent for it.

## How it works

The api-server owns the Schedule rows, the queue that arms them and the decision to fire.
agent-runtime owns what a fire becomes: the Precheck it runs first, the Session it opens and the verdict it reports.
Everything in between belongs to [runtime delivery](runtime-delivery.md), and waking the Agent belongs to [agent-lifecycle](agent-lifecycle.md).

The owner sees every Schedule that runs on their behalf in one list across their Agents, including the ones an Agent set up for itself in chat.

### Recurrence

Each Schedule is a Postgres row, armed as one delayed job on a Redis-backed queue and armed again after every fire.
The next occurrence comes from the Schedule's RRULE in its timezone, or from a cron expression, which always fires in UTC.
An RRULE counts its steps from one fixed start, so its occurrences never depend on when they are computed.
An occurrence inside an enabled **quiet hours** window is dropped, not deferred.
A rule that can never fire, or whose every occurrence is quiet, is refused at save.

### Fire

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/schedules-fire.dark.svg">
  <img src="../diagrams/schedules-fire.light.svg" alt="The queue's job comes due; the api-server commits a trigger event and arms the next occurrence, wakes the Agent and delivers the event; agent-runtime accepts it, runs the Precheck, reports the verdict, and on allow sends the task to the harness, while on decline the api-server restores the activity stamp">
</picture>

When a fire is due:

1. The api-server commits a trigger event to the Agent's runtime outbox, and the fire is durable from here (steps 1 and 2).
   A recurring Schedule arms its next occurrence once the commit succeeds.
2. It bumps the Agent's activity, which wakes a sleeping Agent, without waiting for it.
3. Runtime delivery sends the event once the Agent is `Ready` (step 3).
   The event expires, so an Agent down through several occurrences replays no stale backlog.
4. agent-runtime opens a Session and submits the task as a prompt.
   A fire without a Precheck settles once the prompt is submitted.
   A fire with a Precheck settles the moment the runtime accepts it, and decides afterwards (steps 4 to 7).

A fire can be **held**: on an Agent whose [starter kit](starter-kits.md) onboarding is still pending, or whose payer is at a [spend limit](spend-limits.md).
A held fire starts nothing, arms the next occurrence, and the Schedule shows it as held rather than failed.
A fire on a [disabled](agent-lifecycle.md#disable) Agent is skipped the same way and reads `skipped: agent disabled`: the occurrence is dropped, not run once the Agent is enabled again.
A fire whose saved choices no longer hold, or that no granted provider can run, is refused.
It records the reason and arms the next occurrence.

The agent keeps a last-fire time per Schedule on its disk, so a redelivered fire never runs twice.
That safety net ends where a fire settles.
A Precheck that never finishes, or a Session that fails to open, loses that occurrence, and a recurring check makes it up at the next one.

### Precheck

Most fires of a periodic check, such as "did a new pull request land?", find nothing to do.
Asking that through a model is the most expensive way to answer it, so the Precheck moves the question out of the turn.

The Precheck runs in the machine, in the workspace, with the runtime's environment.
So it reaches GitHub or an API with the same injected credentials the agent gets.
It is told the Schedule, the occurrence and the time of the last fire that actually ran, so "anything new since last time?"
needs no bookkeeping.

The exit code is the verdict, split the way `grep` splits it:

- `0` allows the run.
- `1` declines this occurrence.
- Any other end, including a timeout or a command that will not start, means the Precheck broke.
  A broken Precheck **allows** the run and records the reason, so a typo cannot silence a Schedule for weeks.

What the Precheck prints is appended to the task prompt, so the turn need not find it again.
The tail of a broken Precheck's error output shows in the owner's panel, secrets included.

The runtime reports each verdict over the runtime channel's event report (step 6), and the api-server records it on the Schedule.
A Schedule with a Precheck records its outcome only once the verdict exists.
An allowed fire moves the last-run time.
A declined fire counts toward the number of fires declined since the last run, which tells whether the check still finds anything.
A broken one counts consecutive failures, so a check failing all week says so.
Editing the Precheck clears its error.
When the machine stops mid-check, the last-run time keeps its older value, so the next check finds more rather than skipping work.

A declined fire also undoes its own wake (step 8).
The api-server puts back the activity stamp the fire wrote, unless newer activity arrived meanwhile.
Otherwise a check firing more often than the idle timeout would hold its Agent awake for good.
The Agent still wakes to run the check, since the check runs user code with credentials inside the machine.

### Sessions

A Schedule runs in one of two modes:

- **Fresh**: every fire opens a new Session, and the Schedule lists them over time.
- **Continuous**: the first fire opens a Session and every later fire resumes it, so history carries across fires.
  Its fires queue behind each other, while fresh fires may run side by side.

agent-runtime keeps the link between a Schedule and its Sessions, and resetting a continuous Schedule clears it.
A Schedule may carry a **session title**, stamped on each Session a fire opens and never over a later rename.

### Session choices

A Schedule carries the same choices as a Session: the harness, the model and the harness's settings.
A new Schedule names a **profile**, so an edit of the profile reaches every later fire.
An unset choice takes the agent's scheduled default, which is the chat default unless the owner saved one for Schedules ([harness-config](harness-config.md)).
The choices are checked at save and at each fire with one rule.
A Schedule whose model lost its provider fires on the fallback model rather than refusing every occurrence.

## One-time schedules

A **one-time schedule** is a Schedule whose recurrence is a single moment: a check-back, a retry, a hand-off to a Session of its own.
It needs exactly what a recurring fire needs: a durable arm, a wake and the outbox.
The moment is always absolute, and the answer echoes it, so an agent that miscounted the time finds out.

A single occurrence has no next one to make up for a lost fire, which changes four things:

- **It never re-arms.** It completes once it fired, stays as history beside its Session, and is pruned after a while.
- **Delivery records its result.** It reads *delivering* until its event settles on the machine (*success*) or expires (*missed*).
  A first turn that ends in an error reports the fire failed.
- **Its delivery window is a day**, so an Agent down for a while still gets the task.
- **Nothing may skip it.** It takes no Precheck and no quiet hours, and the onboarding hold does not apply.
  A spend limit only delays it until the limit resets.
  The one exception is a [disabled](agent-lifecycle.md#disable) Agent: a task due while it is disabled is recorded missed, since nothing may start it.

An agent may tie a one-time schedule to the Session that scheduled it.
*Continue* runs the task as a new turn in that Session, keeping its context.
*Report* runs it in a fresh Session and hands the result back to the scheduling Session.
agent-runtime gives each Session its own reference to the platform's tools, so the tie names the Session for certain.
The turn runs unattended, even in a person's chat with no tab open.

Agent-created one-time schedules are capped in how many may wait and how many may be made in an hour, so a buggy task cannot schedule itself without end.

## On-demand run

The owner can fire a Schedule now, to try a reworded task or Precheck without waiting for the cadence.
It is the same fire on the same rail, decided by the Precheck as usual, so what allows here allows there.
It leaves the cadence alone, ignores quiet hours, and expires on its own window.
A run that happens moves the last-run time, and a declined one counts toward the declines.
It is refused, with the reason, for a one-time schedule, on an Agent still onboarding, disabled or at a spend limit, and for choices that no longer hold.

## Guarantees

- A fire is durable once its trigger commits, and the Agent wakes to receive it.
- A redelivered fire never runs twice, and an expired one never replays.
- Quiet hours drop occurrences; they never defer them.
- A broken Precheck allows the run.
- A declined fire does not keep its Agent awake.
- The last-run time moves only for a fire that actually ran.
- A one-time schedule is never skipped by a Precheck, quiet hours or onboarding.

## Related

- [runtime-delivery](runtime-delivery.md): the outbox, events and the event report.
- [agent-lifecycle](agent-lifecycle.md#hibernate): waking, and the activity stamp a fire writes.
- [sessions](sessions.md): how a fire's prompt is queued and run.
- [harness-config](harness-config.md): profiles, defaults and the Model Router.
- [spend-limits](spend-limits.md): the hold on unattended work.
