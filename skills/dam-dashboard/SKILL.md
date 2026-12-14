---
name: dam-dashboard
description: >
  Set up and run a DAM dashboard for the user's DAM agents: an interactive artifact with five tabs.
  Updates lists the starter kit and skill updates of all their agents and applies the ones they tick.
  Waiting for you lists finished chat sessions whose last answer waits for the user, and answers them from the page.
  Agent runtime shows which harness, provider, connection and model each agent runs on, with the history.
  Approvals is the approval inbox of all agents, with every web access request explained and decided from the page.
  Search finds old sessions of any agent from a description of what was done.
  Use when the user asks for a dashboard or overview of their DAM agents, for a way to update many agents at once,
  for the sessions or approvals that wait for them, for what their agents run on, or to find an old session; and when
  you maintain a dashboard that was set up with this skill (refresh, republish, schedules, troubleshooting).
  Needs the DAM connection (the `dam` CLI) and the dam skill; it works only for the person whose agents it lists.
---

The dashboard is a small server this agent runs, plus an interactive HTML artifact that talks to it.
The server reads DAM through the `dam` CLI, as the user, and keeps its state in files.
While it runs it also follows the DAM event stream the web app listens to, so the tabs update within seconds of a change.
The page shows that state, and its buttons ask the server to refresh, apply updates, answer a session or decide an approval.

Read the `dam` skill first when you have not: it explains the CLI, the DAM connection, and what you must never do with credentials.
Read the `platform-artifacts` skill before you publish: it explains `platform.request`, and why the page is interactive and so never public.

## What it shows

| Tab             | What it answers                                                                                                                                                                                                                                                                             | Needs a model?                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Updates         | Which agents run a kit or a skill that has a newer version. The user ticks items and presses *Update*. An unfinished kit update shows the agent's questions in place, with its forms and one-click answers, and a link to its session; a skill update links to the agent's Skills settings. | No                                                |
| Waiting for you | Which finished chat sessions end in a question or a request for the user. A card opens to the agent's whole last answer, its forms and one-click replies, and the user answers from there.                                                                                                  | Only to judge the sessions a script cannot settle |
| Agent runtime   | Who runs on which harness, provider, connection (key) and model, sub-agents, schedules with a model of their own, models and connections used per day, and when the configuration changed.                                                                                                  | No                                                |
| Approvals       | Every agent's pending and past approvals. A web access request shows why the agent wants it, whether it is safe, a risk and a recommendation, and buttons to allow or deny it once, for good, or for the whole host.                                                                        | Only to explain new web requests                  |
| Search          | Which old session the user means: "the memory problem I fixed with the reviewer last week". The server indexes the sessions of all agents; a model plans the search and ranks what it finds.                                                                                                | Yes, on every search (`DASHBOARD_SEARCH_MODEL`)   |

The page is in English by default and has an `EN | CS` switch.
Texts live in `app/i18n.js`, one `[en, cs]` pair per key; add a language by adding a third element to every entry and its code to `LANGS`.
The language and the last tab are kept on the server (`data/prefs.json`), so they survive a new version of the artifact and another browser.
The look is one small design system at the top of `app/index.html`: the tokens (colours for light and dark, radii, spacing) and the shared parts (`.card`, `.chip`, `.seg`, `.toolbar`, `.stat`, `table.tbl`, `.banner`, `.empty`, `.info-i`).
The tabs use those and keep only what is their own (`app/runtime_tab.css`, the styles inside `app/approvals_tab.js` and `app/search_tab.js`).
Change a colour or a radius there rather than in a component, keep every control 32px high, and keep text short: explanations go in a tooltip (ⓘ).

## Rules

1. **Never apply an update yourself.**
   Applying runs `dam kit update` or `dam skill install` on the user's agents.
   Only the user does it, with the page's *Update* button.
   Schedules and chat turns collect and publish; they never apply.
2. **Never answer or continue a session you list.**
   Only the user answers, with the page's reply buttons, which the server sends into the session (`dam run <agent> --session <id> --async`).
3. **Never approve or deny an approval yourself.**
   You explain web requests; the user decides with the page's buttons, which the server sends with `dam approval approve|deny`.
4. **Do not wake sleeping agents for nothing.**
   `dam metrics` and `dam session list|show` wake a hibernated agent; `dam agent list|get` and `dam spend` do not.
   The scripts already avoid waking agents: they ask the platform first (`dam spend daily` for new model calls, the platform's own session records, the event stream) and read sessions only of agents that run or worked since the last look.
   Do not loop `dam metrics` or `dam session` over all agents yourself, and do not shorten the collectors' intervals without a reason.
5. **Never read, print or store the DAM token.**
   The `dam` CLI inside an agent is already signed in as the user; the server passes the connection's placeholder on to the event stream and never sees the real token.
6. **Say what sharing shows.**
   The page is private.
   A page the user shares with named people carries a snapshot of the user's agents (names, versions, models) in its HTML, and those people use the page under the user's authority.
   The server refuses everyone but the owner for live data and for every action, and the user decides who is on the list in the Share dialog; you cannot.

## Set up

`<skill>` is the folder that holds this `SKILL.md`.

1. **Check the agent.**
   Run `bash <skill>/scripts/setup.sh --check`.
   `dam agent list --json` must work; if not, the agent lacks the DAM connection (`dam connection grant <agent> --connection <the DAM connection>`; the user can also grant it in the web app under Configure agent › Connections).
   The agent must be a machine that runs openrc services (the default); the server is an openrc user service.
2. **Install.**
   Run `bash <skill>/scripts/setup.sh`.
   It copies the code to `~/work/dam-dashboard/app/`, writes the `dashboard` command and `daily.sh` next to it, creates the `dam-dashboard` service (a Login item, started at every boot), and checks that the server answers on `127.0.0.1:5555`.
   State lives in `~/work/dam-dashboard/data/` and survives a re-install.
   Port 5555 is fixed by the platform and used by one artifact API per agent: if another artifact on this agent already uses it, tell the user and stop.
3. **Settings.**
   Ask the user for their time zone and write `export DASHBOARD_TZ=<IANA name>` in `~/work/dam-dashboard/dashboard.env`.
   For the *Search* tab, offer a model: one of this agent's models (the agent's model settings list them), written as `export DASHBOARD_SEARCH_MODEL=<provider>/<model>`, and `export DASHBOARD_SEARCH_DIALECT=openai` when its connection speaks the OpenAI API rather than Anthropic's.
   Every search is one short tool loop on that model, about 10 to 60 seconds, on the user's spend.
   Without a model the tab says so and only the index is built.
   The file lists the other settings, all commented out; after a change run `rc-service --user dam-dashboard restart`.
4. **Collect.**
   Run `~/work/dam-dashboard/daily.sh`.
   It collects the updates and the sessions and builds `data/dist.html`.
   It takes a few minutes with many agents; if your turn may end first, start it with `platform-keep -- ~/work/dam-dashboard/daily.sh`.
   It looks at the sessions of an agent only when that agent made a model call since the last look, so it does not wake agents that did nothing, and it applies nothing.
5. **Publish** the page, [see below](#publish-the-page).
6. **Offer the schedules** in [references/schedules.md](references/schedules.md) and create the ones the user wants.
   The daily refresh is the useful minimum; the others are optional.
7. **Offer the first runs that fill the other tabs.**
   The *Agent runtime* tab fills only from the collector's runs; its first run is `~/work/dam-dashboard/dashboard runtime-collect` (about 4 minutes; use `platform-keep` as above).
   The *Search* index fills by itself every 15 minutes with the agents that worked; `dashboard search-index --wake` reads all agents' sessions at once, which wakes every agent and takes a few minutes per hundred sessions: ask first.
8. **Session links.**
   The page links sessions to the DAM web app.
   It asks the user for the web app's address when it cannot work it out; any DAM page URL pasted there is enough.

## Publish the page

`~/work/dam-dashboard/dashboard build` writes `~/work/dam-dashboard/data/dist.html`: the page with the current data inlined as a snapshot, so it still reads when the server is down.

First publication:

1. Call `list_artifact_folders`; use a folder only when one fits by its name.
2. Call `create_artifact_upload_url` with `file_name` `dam-dashboard.html`, then upload:
   `curl -sS -o /dev/null -w '%{http_code}' -X PUT -H 'Content-Type: text/html' --data-binary @$HOME/work/dam-dashboard/data/dist.html '<url>'` must print `200`.
3. Call `create_artifact` with `title` "DAM dashboard", `interactive: true`, the `upload_ref`, `source_path` `dam-dashboard/data/dist.html`, and the visibility private (the default; an interactive artifact can never be public).
4. Write the artifact `id` to `~/work/dam-dashboard/data/artifact-id`.
5. Tell the user the page is private, and that it talks to this agent's server when they open it in the app beside a chat with this agent.
   Elsewhere it shows the last snapshot.
   Its first request wakes this agent when it sleeps, which can take up to 2 minutes.

Later publications: `dashboard build`, upload the same way, then `update_artifact` with the id from `artifact-id` and the new `upload_ref`.
The share link stays the same and shows the newest version.
Publish again only when a collection changed what the user would see, not on every run.

## Everyday commands

All of them run `~/work/dam-dashboard/dashboard <command>`.

| Command                                          | What it does                                                                                                                            | Model? | Wakes agents?                                                   |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ------ | --------------------------------------------------------------- |
| `collect`                                        | Collect the updates into `state.json`, then `build`.                                                                                    | No     | No                                                              |
| `build`                                          | Write `data/dist.html` from the state files.                                                                                            | No     | No                                                              |
| `serve`                                          | The HTTP API and the event stream follower; the service runs it.                                                                        | No     | Only agents that already run                                    |
| `sessions-collect [--precheck]`                  | Read the finished sessions of the last 14 days that changed; with `--precheck` exit 0 only when some wait for a verdict.                | No     | Only an agent that made a model call since the last look        |
| `sessions-pending [--limit N]`                   | JSON of the sessions that wait for a verdict.                                                                                           | No     | No                                                              |
| `sessions-set`                                   | Read verdicts as JSON on stdin and store them.                                                                                          | No     | No                                                              |
| `runtime-collect [--full] [--wake] [--precheck]` | Refresh the *Agent runtime* data. `--wake` also asks hibernated agents for their models, which wakes them. `--precheck` always exits 1. | No     | Only with `--wake`                                              |
| `runtime-show`                                   | Short text summary of the runtime data.                                                                                                 | No     | No                                                              |
| `approvals-collect [--precheck]`                 | Read the approval inbox and the signals of every web request; with `--precheck` exit 0 only when one waits for an analysis.             | No     | No                                                              |
| `approvals-pending`                              | JSON of the web requests that wait for an analysis.                                                                                     | No     | No                                                              |
| `approvals-set`                                  | Read analyses as JSON on stdin and store them.                                                                                          | No     | No                                                              |
| `search-index [--wake] [--running-only]`         | Bring the search index up to date. `--wake` reads every agent's sessions.                                                               | No     | Only with `--wake`, or an agent that worked since the last look |
| `search "query" [--agent ID]`                    | Run one search from the command line and print the result.                                                                              | Yes    | No                                                              |

`~/work/dam-dashboard/daily.sh` runs `sessions-collect`, `collect` and `build`.
For an unfinished kit update, `collect` finds its session in the sessions cache and asks only an agent that runs right now for its session list, so it wakes nothing.

## Answer the server's own runs

While it runs, the server starts headless runs of this agent itself (`dam run --async`): one titled "New answers of the agents to judge" when finished sessions wait for a verdict, and one titled "New web access requests of the agents to explain" when a web request waits.
Each prompt names the reference to follow; do exactly that and nothing else.
`DASHBOARD_SESSIONS_AUTORUN=0` and `DASHBOARD_APPROVALS_AUTORUN=0` in `dashboard.env` turn them off.

## Explain the web requests

When `approvals-collect` leaves web requests without an analysis, follow [references/approvals-review.md](references/approvals-review.md).
No new version of the page is needed: it reads the analyses live.
The *Analyse now* link on a request sends this task to you as a prompt.

## Judge the sessions

When `sessions-collect` leaves sessions that wait for a verdict, a model has to decide which ones really wait for the user.
Follow [references/sessions-review.md](references/sessions-review.md), then publish a new version of the page.
The *Evaluate now* button on the tab sends this task to you as a prompt.

## Update the dashboard itself

When the skill has a newer version (`dam skill install <agent> --source <source> --name dam-dashboard`, or the user updates it in the web app), run `bash <skill>/scripts/setup.sh` again.
It replaces `app/`, keeps `data/`, and restarts the server.
Then run `dashboard build` and publish a new version.

## When something does not work

- **The dot beside the title is grey or amber.**
  Green means the server follows the DAM event stream and the page reloads a tab when its data changes.
  Grey or amber means the stream is reconnecting or off (`DASHBOARD_LIVE=0`): the tabs still refresh on their own timers and with *Refresh*.
  `curl -s 127.0.0.1:5555/live?full=1` shows the stream's state.
- **Search says it needs a model, or a search fails with "model call failed".**
  Set `DASHBOARD_SEARCH_MODEL` (and `DASHBOARD_SEARCH_DIALECT`) in `dashboard.env` and restart the service.
  A refusal names the reason: a model this agent does not hold, or a dialect its connection does not serve.
- **The page says the agent's server is not running.**
  Run `bash <skill>/scripts/setup.sh --check`, then `rc-service --user dam-dashboard start`.
  The server stops while the agent sleeps and starts again at boot; the page shows the last snapshot in the meantime.
- **`setup.sh` says the server does not answer.**
  Read `~/.local/state/rc/dam-dashboard.err`.
  Usually something else holds port 5555, or Python failed to start.
- **A collection fails with `cannot reach server`.**
  The DAM server did not answer.
  Run `dam agent list --json` to see; try again later.
  Nothing in the state files is lost, and the previous snapshot stays.
- **A tab says nothing waits, but sessions exist.**
  Sessions of schedules, Slack, Telegram and artifact buttons are ignored on purpose.
  For sessions written in a language other than English the question detector needs extra words: see `DASHBOARD_EXTRA_CUES` in [references/sessions-review.md](references/sessions-review.md).
- **Remove it.**
  Run `bash <skill>/scripts/uninstall.sh`; it stops the service and removes its login link.
  The code and the data stay in `~/work/dam-dashboard/`; delete the folder and the artifact by hand, and ask the user before you delete the artifact.

## Files

```
SKILL.md
scripts/setup.sh       install or update; --check reports
scripts/daily.sh       template of the refresh script setup.sh writes next to the code
scripts/uninstall.sh   stop and remove the service
references/schedules.md        the four optional schedules, ready to create
references/sessions-review.md  how to judge the waiting sessions
references/approvals-review.md how to explain the web access requests
app/dashboard.py       CLI and HTTP API (updates, preferences, routes)
app/sessions_review.py waiting-sessions logic, the expanded card and replies
app/runtime_board.py   agent runtime data and history
app/approvals.py       approval inbox, web request signals, decisions
app/search_board.py    session index and the search loop
app/live.py            DAM event stream follower; GET /live tells the page what changed
app/paths.py           where the state lives
app/index.html         the page; i18n.js, sessions_detail.js, runtime_tab.js, runtime_tab.css, approvals_tab.js and search_tab.js are inlined into it at build
```
