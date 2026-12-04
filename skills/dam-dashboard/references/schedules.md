# Schedules for the DAM dashboard

Offer these to the user; create only the ones they want, with the `create_schedule` tool (see the `platform-schedules` skill).
Ask for their time zone and use an `rrule` with it, so the time holds across daylight saving.
All four run in a fresh session each.

While the dashboard's server runs, it follows the DAM event stream and refreshes the tabs by itself, and it starts the model runs for new sessions and web requests on its own.
The server stops while this agent sleeps, so the schedules are what keeps the data current then: 2 and 4 are a fallback, 1 refreshes the snapshot in the page, and 3 is the only source of the runtime history.
Paths use `$HOME`, which is where `setup.sh` installs the dashboard (`~/work/dam-dashboard`).

## 1. Daily refresh (the useful minimum)

Collects the updates and the sessions once a day and publishes a new version of the page, so the snapshot in it is current when the user opens it.

- name: `DAM dashboard – daily refresh`

- rrule: `FREQ=DAILY;BYHOUR=7;BYMINUTE=0` (in the user's time zone)

- task:

  ```
  Daily refresh of the interactive artifact "DAM dashboard" (the artifact id is in $HOME/work/dam-dashboard/data/artifact-id).

  1. Run `bash $HOME/work/dam-dashboard/daily.sh`. It starts the artifact's server if needed, collects the update report and the finished sessions of all the user's DAM agents, and builds $HOME/work/dam-dashboard/data/dist.html. If it fails, say so in your final message and stop.
  2. Publish dist.html as a new version of the artifact, as the dam-dashboard skill's "Publish the page" describes (create_artifact_upload_url, curl PUT, update_artifact with the id from artifact-id).
  3. Final message: one short line with the counts from daily.sh's output, for example "6 kit and 16 skill updates to apply, 17 agents checked".

  NEVER apply any update yourself (no `dam kit update`, no `dam skill install`) – the user picks them in the page. Change nothing else.
  ```

## 2. Review the sessions that wait for the user (optional)

Costs a model turn only when a session needs a verdict: the precheck collects first and exits 1 when nothing waits, which skips the run.

- name: `DAM dashboard – sessions review`

- rrule: `FREQ=HOURLY;BYMINUTE=20`

- precheck: `$HOME/work/dam-dashboard/dashboard sessions-collect --precheck`

- task:

  ```
  Hourly review for the interactive artifact "DAM dashboard", tab "Waiting for you" (the artifact id is in $HOME/work/dam-dashboard/data/artifact-id). The precheck has already run `dashboard sessions-collect`, so some finished sessions of the user's agents wait for a verdict (its output is appended below). If the output says the collection failed, say so in the final message and stop.

  Follow the dam-dashboard skill's references/sessions-review.md exactly: read `sessions-pending`, decide for each session whether the agent's last answer waits for the user (question) or is only information (info), write a short summary, save the verdicts with `sessions-set`, and – only if at least one verdict was saved – run `dashboard build` and publish a new version of the artifact.

  Hard rules: never continue, answer or message any of those sessions or agents; never run `dam run`, `dam kit update` or `dam skill install`; change nothing else.

  Final message: one short line, for example "Reviewed 5 sessions, 2 wait for you."
  ```

## 3. Collect the agent runtime (optional)

Fills the *Agent runtime* tab: it records the agents' default configuration and the models they used, which the platform does not keep for past sessions.
The collection takes about 4 minutes and a precheck has a 2-minute limit, so the precheck starts it detached and exits 1: no model turn runs.

- name: `DAM dashboard – runtime collector`

- rrule: `FREQ=HOURLY;INTERVAL=3;BYMINUTE=20`

- precheck: `platform-keep --log /tmp/dam-dashboard-runtime.log -- $HOME/work/dam-dashboard/dashboard runtime-collect >/dev/null 2>&1; exit 1`

- task (runs only when the precheck itself broke):

  ```
  This schedule only collects data in its precheck and normally starts no model turn. If you see this task, the precheck failed: run `$HOME/work/dam-dashboard/dashboard runtime-collect` and, if it ends with an error, say in one sentence what it was. Change nothing else, and wake no agent (`dam metrics` and `dam session` wake hibernated agents).
  ```

The collector asks only the agents that run right now for their models; hibernated ones keep their cached data.
The page's *Load sleeping* button wakes them on purpose.

## 4. Explain the agents' web access requests (optional)

Costs a model turn only when a web request waits for an analysis: the precheck reads the approval inbox and exits 1 when nothing new waits.
A held request expires after about 30 minutes, so a longer interval explains most of them too late.

- name: `DAM dashboard – approvals review`

- rrule: `FREQ=MINUTELY;INTERVAL=15`, with quiet hours for the night (for example 22:00–07:00 in the user's time zone)

- precheck: `$HOME/work/dam-dashboard/dashboard approvals-collect --precheck`

- task:

  ```
  Review for the interactive artifact "DAM dashboard", tab "Approvals". The precheck has already read the approval inbox, and some web access requests of the user's agents wait for an analysis (its output is appended below). If the output says the collection failed, say so in the final message and stop.

  Follow the dam-dashboard skill's references/approvals-review.md exactly: read `approvals-pending`, explain for each request why the agent wants it and whether it is safe, and store it with `approvals-set`. Do not publish the artifact.

  Hard rules: never approve or deny a request (`dam approval`), never change network rules, never write to other agents; never call `dam session` or `dam metrics` for an agent that is not running.

  Final message: one short line, for example "Explained 2 requests, 1 is risky."
  ```
