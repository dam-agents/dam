# Explain the agents' web access requests

The *Approvals* tab shows the approval inbox of all the user's agents, the last 14 days of it.
For the requests to reach the web it explains **why the agent wants it** and **whether it is safe**:

- `ext_authz`: a request the network gateway holds because no rule covers its host; it expires after about 30 minutes.
- `egress_proposal`: a rule an agent proposed ahead of need, with its own reason.
- `web_search`: a held web search.

The user decides with the page's buttons: allow once, allow always, allow the whole host, deny once, deny always.
The other approvals (tool approvals, spend limits) are only listed.

## What the script does (no model)

`dashboard approvals-collect` reads `dam approval list --status all` and gathers signals for every web request:

- `category`: a guess from the host name (`registry`, `code`, `ai`, `storage`, `docs`, `risky`, `ip`, `ip-private`, `internal`, `unknown`).
  `internal` only matches the domains in `DASHBOARD_INTERNAL_DOMAINS` (a regex alternation in `dashboard.env`, for example `example\.com|example\.net`).
- `trusted`: the host is on the platform's trusted list.
- `otherAgents`: the user's other agents that already hold an allow rule for it; `allowAll` those with a rule for every host (`*`); `deniedBy` those with a deny rule.
- `past`: what the user decided for the same host before (allowed, denied, expired).
- `flags`: `exfil-host`, `ip-literal`, `odd-port`, `write-method`, `wildcard-host`, `punycode`.
- `context`, only while the asking agent runs (reading sessions wakes a sleeping one): the session it was working in, its task (`task`), the steps that name the host (`snippets`, `hit: true`) and its last answer (`lastAgent`).

While the server runs, a new web request starts one headless run of this agent (`dam run --async`, titled "New web access requests of the agents to explain") that writes the analysis, at most once per request every 10 minutes.
Set `DASHBOARD_APPROVALS_AUTORUN=0` in `dashboard.env` to leave it to the schedule and the *Evaluate now* button.

## What you do (the model)

1. Run `~/work/dam-dashboard/dashboard approvals-collect`, then `~/work/dam-dashboard/dashboard approvals-pending`.
   It prints JSON with the pending web requests that have no analysis yet.
   When it is empty, stop.

2. For each request, find out **why**:
   - `reason` (of an `egress_proposal`) is the agent's own justification: check that it fits what the agent does.
   - `context.task`, `context.snippets`, `context.lastAgent` and `context.title` show what the agent was doing.
   - When the context is missing, you may read the sessions of an agent whose `agentState` is `running`: `dam session list <agentId> --json` and `dam session show <agentId> <sessionId> --json` (the steps are under `steps`).
     **Never** call `dam session` or `dam metrics` for an agent that does not run: it would wake it.
   - When you cannot tell, say so ("The context does not show …"); never make a reason up.

3. Judge **safety**:
   - Who the host is, if you know it, and what goes there: downloading a package or documentation (reading) is not sending data out (POST, webhooks, paste services, tunnels: a risk of leaking data or secrets).
   - Does the host fit the agent's task?
     A typo, punycode or a look-alike of a known domain (typosquatting)?
     A bare IP address, an unusual port?
   - The signals: `trusted` (low risk), `otherAgents`, `past`.
   - A whole host (any method and path) against a narrow rule: recommend the narrowest that does the job.
   - **Do not contact the host yourself** (curl, a browser): you would raise an approval request of your own.
     A DNS lookup (`getent hosts`) is fine.

4. Store the analyses: `~/work/dam-dashboard/dashboard approvals-set`, with this JSON on stdin:

   ```json
   [{"id": "…", "why": "Installs the package foo with pip for the task it was given.", "safety": "A package download from the official index; nothing is sent out.", "translations": {"cs": {"why": "…", "safety": "…"}}, "risk": "low", "recommend": "allow"}]
   ```

   - `why`: one or two English sentences; `safety`: one to three, saying why it is or is not safe and what to watch.
     Plain text, no markdown, without the agent's name (the page shows it), concrete ("Installs the package X with pip …"), never generic.
   - `translations`: the same texts in the page's other languages the user uses (`LANGS` in `app/i18n.js`), optional.
   - `risk`: `low`, `medium` or `high`.
   - `recommend`: `allow_once` (only this request), `allow` (a lasting rule for this host, method and path), `allow_host` (the whole host), `deny_once`, `deny`, or `ask` (unclear: the user should ask the agent).

## Hard rules

Never approve or deny a request yourself (`dam approval approve|deny`): the user decides with the page's buttons.
Never change network rules, and never write into other agents' sessions.
Do not publish the artifact for this: the page reads the analyses live from the server.
