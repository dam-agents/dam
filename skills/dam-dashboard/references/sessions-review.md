# Judge the sessions that wait for a verdict

The *Waiting for you* tab lists the finished chat sessions of all the user's agents whose last answer waits for the user.
Sessions of schedules, Slack and Telegram, and sessions the artifact's buttons started, are ignored on purpose.

## What the script does (no model)

`dashboard sessions-collect` goes through the sessions of the last 14 days, reads the last answer of every session that changed since the last look, and settles the ones that obviously ask nothing as `info`: no question mark, and none of the words that ask for a reaction.
The rest wait for your verdict.
It reads the sessions of an agent only when that agent made a model call since the last look, so it does not wake the agents that did nothing.
On the first look at a sleeping agent it first asks the platform's own session records, which wake nothing, and skips the agent when they show no chat session in the window.

While the server runs, it also follows the DAM event stream: a session that ends on an awake agent is read within seconds, and the server then starts one headless run of this agent (`dam run --async`, titled "New answers of the agents to judge") that writes the verdicts.
That run comes at most every 10 minutes, after the answers stopped coming for 45 seconds.
Set `DASHBOARD_SESSIONS_AUTORUN=0` in `dashboard.env` to leave the verdicts to the schedule and the *Evaluate now* button.

The word list is English.
For sessions in another language set `DASHBOARD_EXTRA_CUES` to a regex alternation of that language's request words, for example `DASHBOARD_EXTRA_CUES='potvrď|schval|řekni'`.
Put `export DASHBOARD_EXTRA_CUES='…'` in `~/work/dam-dashboard/dashboard.env`, which the `dashboard` command reads and `setup.sh` never overwrites, then run `rc-service --user dam-dashboard restart`.
A session in a language with no cues is settled as `info` unless it contains a question mark.

## What you do (the model)

1. Run `~/work/dam-dashboard/dashboard sessions-pending --limit 40`.
   It prints JSON with, for each session, `key`, `fetchedFor`, `agent`, `title`, `updatedAt` and `text` (the end of the agent's last answer).

2. Decide a verdict for each:
   - `question`: the answer waits for the user.
     It asks something, asks for a decision, a confirmation, an approval or a missing detail, or it is blocked until the user does something (merges, answers a form, approves a request).
   - `info`: a report of a result, a status, or the answer to a question.
     Also an optional offer ("if you want, tell me"), a polite closing question after a complete answer ("Nothing needs you.
     Want me to…?"), an answer addressed to other people, and work that ended midway without asking.

3. Write `summary`: one English sentence of at most about 160 characters, plain text with no markdown and without the agent's name (the row shows it).
   For a `question`, say exactly what it asks or waits for: "Asks whether…", "Waits until…", "Needs to know…".
   For an `info`, say what it reported or finished.
   When the user writes to you in a language the page offers (`LANGS` in `app/i18n.js`, besides English), also give the same sentence in that language under `summaries`, for example `{"cs": "…"}`.

   For a `question`, add `replies` when you can: two or three short ready answers of at most about 80 characters, which the user sends with one click from the expanded card.
   Write them in the language of the session (the one the agent wrote in), as an instruction to the agent ("Yes, push it and open the PR", "No, not yet").
   Put the recommended or default answer first; one answer may cover two questions ("1) yes 2) no").
   Leave `replies` out when the text contains `[FORM FOR THE USER]` (the page draws the agent's form itself), and when no answer works without a detail from the user (a name, an address, a text).

4. Store the verdicts: `~/work/dam-dashboard/dashboard sessions-set`, with this JSON on stdin:

   ```json
   [{"key": "…", "fetchedFor": "…", "verdict": "question", "summary": "Asks whether to merge the pull request.", "summaries": {"cs": "Ptá se, zda mergnout pull request."}, "replies": ["Yes, merge it", "No, wait"]}]
   ```

   Copy `key` and `fetchedFor` unchanged.
   A session that changed meanwhile is skipped, and the next collection offers it again.

5. When more sessions are pending, repeat 1 to 4, at most twice.

6. When you stored at least one verdict, run `dashboard build` and publish a new version of the page (the skill's *Publish the page*), unless your prompt says not to.
   The page reads live data while the server runs; the new version only refreshes the snapshot it shows elsewhere.

## Hard rules

Never continue, answer or message any of these sessions or agents.
Only the user answers them, with the page's buttons, which send the answer into the session (`dam run <agent> --session <id> --async`).
Never run `dam run`, `dam kit update` or `dam skill install` here.
Change nothing else.
