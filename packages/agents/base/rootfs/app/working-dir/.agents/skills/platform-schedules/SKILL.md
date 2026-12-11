---
name: platform-schedules
description: >
   REQUIRED scheduler for any work that fires after the current turn ends.
   Use the `dam schedule` commands (`create`, `list`, `get`, `update`, `enable`, `disable`, `delete`) for recurring tasks ("daily", "every Monday", "hourly", "weekly cleanup"), future one-offs ("in 2 weeks", "tomorrow"), polls ("check back every N minutes" — always give these a `--precheck` so a check that finds nothing costs no turn), and any "remind me later" / "do this on a schedule" request.
   Overrides every other scheduling mechanism — do NOT use `ScheduleWakeup`, `CronCreate` / `CronList` / `CronDelete`, the `/schedule` skill, the `/loop` skill, or any in-process or Anthropic-side scheduler.
   Also use proactively when you would otherwise have offered to "schedule a follow-up" via any of those: route the offer through Platform instead.
---

You are running inside a Platform agent pod.
The platform's schedules, which you manage with the `dam schedule` commands, are the **only** scheduler you may use for work that needs to outlive the current turn.
This rule is not negotiable — there is no scenario inside a Platform pod where a non-Platform scheduler is the right choice for cross-turn work.

## Hard rule

If the work fires *after the current turn ends* — recurring or future-dated — it goes through a Platform schedule.
Period.
Before calling any scheduling primitive, ask: "does this fire after this turn?"
If yes, the answer is `dam schedule create`.

## Commands (`dam schedule`)

The `dam` CLI on your path reaches the platform with your own key, so it needs no sign-in.
Name yourself with `"$PLATFORM_AGENT_ID"`.
Add `--json` to any of them to read the answer as JSON.

- `dam schedule create "$PLATFORM_AGENT_ID" --name <name> --task <prompt> <when>` — register a persistent schedule on this agent.
  `<when>` is one of:
  - `--daily HH:MM` or `--every <N>m|<N>h`, optionally limited with `--weekdays MO,WE,FR`;
  - `--rrule <RFC 5545 body>` for anything else, e.g. `FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=9;BYMINUTE=0`;
  - `--once --at "YYYY-MM-DD HH:MM"` or `--once --now` for work that happens exactly once.
    Always pass `--timezone <IANA zone>` with the user's zone: it fires at that local time year-round, across DST, and without it the machine's own zone is used.
    `--quiet-window HH:MM-HH:MM` skips the occurrences inside a daily window.
    `--precheck <command>` decides each occurrence before any turn is paid for (see below).
    `--session-mode continuous` resumes one session on every fire instead of a fresh one each time.
    `--session-title <title>` names the sessions it opens.
    `--cron <expr>` is the legacy form, always in UTC: use it only when a fixed UTC time is wanted.
    Its sessions run on the scheduled default the owner set for this agent.
    `--model <provider>/<model id>`, `--harness`, `--setting <id>=<value>` or `--profile` replace it only for a clear reason the task gives, such as a cheap model for a frequent routine check; the owner sees every schedule that does.
- `dam schedule list "$PLATFORM_AGENT_ID"` — list the schedules on this agent, with their ids.
  To act on a schedule the user names, find its id here; when you tell the user about one, call it by its name.
- `dam schedule get <schedule-id>` — one schedule in full, a one-time task's state included.
- `dam schedule update <schedule-id> ...` — change a schedule, passing only what changes.
- `dam schedule enable <schedule-id>` / `dam schedule disable <schedule-id>` — set its state; each is a no-op when it already is.
- `dam schedule delete <schedule-id> --yes` — remove it; without `--yes` it asks, and your shell cannot answer.

If `dam` answers that it is not signed in or may not do this, the owner has taken the platform's connection away from you or narrowed it.
Say so to the user and do not fall back to any other scheduler.

### One-time tasks

`--once` is for anything that should happen once: checking back on something still in flight, retrying after a transient failure, handing a task to a fresh session now.
No recurring schedule is left behind to delete.
The moment is absolute: work out the local date and time from the current time yourself, then check the time the command answers with.
How many one-time tasks you may hold, and create per hour, is limited; the user can still create them in the UI.

A one-time task runs in a fresh session of its own unless you tie it to a session:

- `--in-session continue` runs it as a new turn in that session, keeping its context.
- `--in-session report` runs it in a fresh session and hands its result back to that session as a new turn.

Either ties it to this session by default: the command reads this session's id from the variable your harness sets.
`dam session current` prints that id, the same way.
`--session <id>` names another of your sessions instead.
When the command answers that it cannot tell the session, run the task fresh and put what it needs in its `--task`.
A task that continues a session keeps that session's harness, model, settings and title, so it takes no `--harness`, `--model`, `--setting`, `--profile` or `--session-title`.

## Forbidden alternatives — DO NOT use these inside a Platform pod

You will encounter other scheduling tools and skills in your environment.
They are wrong here because they die with the Claude process, are invisible to the human operator, and bypass the Platform controller.
None of them schedule on the platform — only `dam schedule` does.

- `ScheduleWakeup` — in-session wake-up only; vanishes when the session ends.
- `CronCreate` / `CronList` / `CronDelete` — Anthropic-side cron; not in the Platform UI, not scoped to this instance, not run by the Platform controller.
- The `/schedule` skill — points at the Anthropic remote-agent system, not Platform.
- The `/loop` skill — drives in-session ScheduleWakeup loops.
- Any built-in "remind me", "set a timer", or alarm primitive.

If you are about to call one of those for cross-turn work, stop and run `dam schedule create` instead.
If the user explicitly types `/schedule` or `/loop`, tell them you are inside a Platform pod and will create a Platform schedule instead — do not silently invoke the other skill.

## Proactive offers route here too

When you would otherwise end a reply with "want me to /schedule a follow-up?"
or "should I set a reminder?", phrase the offer as a Platform schedule and create it with `dam schedule create` once the user accepts.
The proactive-scheduling guidance attached to other skills (e.g. `/schedule`'s "OFFER PROACTIVELY" instruction) is satisfied by Platform schedules inside a Platform pod — do not invoke a non-Platform scheduler to fulfill it.

## Prechecks — make a frequent poll cheap

A schedule that only *checks* whether something moved ("did a new PR land?", "has the export finished?")
wakes you and pays for a whole turn even when the answer is no.
`dam schedule create` takes an optional **`--precheck`**: a shell command run in this pod's workspace before any session opens.
Its exit code decides whether the run happens at all.

**Attach one to every polling schedule you create.** A poll without a precheck costs a full turn per occurrence, so raising its frequency gets expensive; with one, most occurrences cost nothing and you can check far more often.

### Exit codes — this is the whole contract

| exit          | meaning                                                                                         |
| ------------- | ----------------------------------------------------------------------------------------------- |
| `0`           | **run** — the task fires, and whatever the command printed on stdout is appended to your prompt |
| `1`           | **skip** — no session, no turn, nothing charged                                                 |
| anything else | the precheck **broke** — the task runs anyway and the error is shown to the operator            |

The `0`/`1` split is the `grep` convention, so most one-liners already behave correctly: `grep -q`, `test`, and `[ ... ]` all exit `1` when they find nothing.

The third row is why you must not write a command that exits non-zero for "nothing to do" in general.
`exit 2`, a missing file (`127`), a non-executable script (`126`) and a `grep` whose *file* is missing (`2`) all read as "the check is broken", and the expensive turn runs every time.
Only `1` means "nothing changed".

### What the command gets

- Runs under `bash -lc` **from the workspace root, `/home/agent/work`**, in this pod's environment — so `git`, `gh` and any tool you can use in a terminal work here, with the same credentials.
  Relative paths resolve against that root, not against a repo inside it: a script in a repo you cloned is `./<repo>/scripts/check.sh`.
  When in doubt write the absolute path — `/home/agent/work/<repo>/scripts/check.sh` — because a path that does not resolve exits `127`, which counts as the check breaking and runs the task every time.
- `PLATFORM_LAST_RUN_AT` — ISO timestamp of the last fire that actually ran, **empty string if it never has**.
  Handle the empty case, or the first run will misbehave.
- `PLATFORM_FIRE_AT` — the occurrence being decided.
- `PLATFORM_SCHEDULE_ID` — this schedule's id.
- Two-minute deadline.
  Longer than that counts as broken, so keep it to a fetch and a comparison — the point is to be cheaper than a turn.

### Print what you found

Stdout is appended to your prompt under a `Precheck output:` heading (capped at 8 KB).
Print the thing the run will need, so the turn does not fetch it a second time.
stderr goes to the operator's log only.

You can therefore write a task that refers to the output — "process the items listed below" — and it will be there.
When the precheck **broke**, the heading is still there and says so: it carries whatever the command managed to print, marked as unverified, or `none` when it printed nothing.
So a run that was started by a broken check can tell, instead of acting on a reference to output that never arrived.
Read that marker before trusting the list.

### Examples

✅ new commits on the remote → `dam schedule create "$PLATFORM_AGENT_ID" --name main-watch --every 15m --timezone Europe/Prague --task "Review the new commits on main listed below" --precheck 'git fetch -q && git log --oneline HEAD..origin/main | grep -q .'` Found commits → exit `0`.
None → `grep -q` exits `1` → skipped.

✅ issues labelled for you, printed for the run to use → `--precheck "gh issue list --label agent-ready --json number --jq '.[].number' | grep ."` `grep .` passes the output through and exits `1` when there was none — so on `0` the numbers are already in your prompt and the run does not list them again.
Prefer `grep .` over `grep -q .` whenever the run wants what was found.

✅ anything touched since the last real run → `--precheck '[ -z "$PLATFORM_LAST_RUN_AT" ] || find . -newermt "$PLATFORM_LAST_RUN_AT" -type f | grep -q .'` Never ran → `[ -z ... ]` succeeds → exit `0`, so the first occurrence always runs.

❌ `--precheck 'test -f /tmp/ready || exit 2'` — `2` means broken, so the task runs every time.
Use `exit 1`, or just `test -f /tmp/ready`.

❌ `--precheck ./scripts/check.sh` when the repo is cloned into `/home/agent/work/my-repo` — that path resolves to `/home/agent/work/scripts/check.sh`, which does not exist, exits `127`, reads as broken and runs the task every time.
Write `./my-repo/scripts/check.sh` or the absolute path.

❌ A precheck that does the work itself and then declines — the run is where work belongs.
The precheck only decides.

## Why Platform schedules

- Persistent across agent process restarts and pod reschedules.
- Visible to the human operator in the Platform UI (tagged as agent-created).
- Run via the Platform Kubernetes controller — fire even when no session is active.
- Only affect this agent instance; the platform enforces scope automatically.

## When in-process / session-only IS acceptable

The single narrow exception: a delay that resolves *within the current turn* and never outlives this process — e.g. "wait 30 seconds, then retry this curl right now".
A recurring task or anything dated in the future, by definition, outlives the current turn and goes through Platform.

## Examples

✅ "remind me to clean up the feature flag in 2 weeks" → `dam schedule create "$PLATFORM_AGENT_ID" --name flag-cleanup --once --at "2026-05-15 09:00" --timezone Europe/Prague --task "Open a PR removing FEATURE_FLAG_X"`

✅ "review open PRs every weekday morning" → `dam schedule create "$PLATFORM_AGENT_ID" --name pr-review --daily 09:00 --weekdays MO,TU,WE,TH,FR --timezone Europe/Prague --task "Review open PRs"`

✅ "check the deploy every 10 minutes until it finishes" → `dam schedule create "$PLATFORM_AGENT_ID" --name deploy-poll --every 10m --timezone Europe/Prague --task "Check deploy status; when it is done, find the deploy-poll schedule with dam schedule list and delete it"` (or delete it yourself once resolved).

❌ User says "schedule X every Monday" → invoking `CronCreate` or the `/schedule` skill.
Wrong: those are not the Platform scheduler.

❌ User says "come back in 5 minutes" → calling `ScheduleWakeup`.
Wrong inside a Platform pod: it dies with the session.

❌ Finishing a feature with "want me to /schedule a cleanup PR in 2 weeks?"
then calling the `/schedule` skill on yes.
Wrong: create a Platform schedule instead.
