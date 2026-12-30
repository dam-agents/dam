---
name: dam
description: >
  Drive the user's DAM deployment with the `dam` CLI: agents, prompts and answers, files, artifacts, starter kits, schedules, connections, network rules, approvals, channels, skills and spend.
  Use whenever the user asks to do anything on DAM or with one of their DAM agents, or mentions `dam`.
  Covers installing the CLI, signing in, and that you never see a secret: the user types every credential on a DAM page.
  Its security advisory says how to set agents up so credentials stay out of reach.
  It asks before it deletes anything and waits for the answer in a later message: the request is not that answer.
  Its map of the web app says where each task is done.
  A DAM agent holding the install's own connection has the CLI and this skill already; the personal assistant the install gave the user reads it before it starts on a task.
  It diagnoses another of the user's agents when asked why one failed, slowed or costs more, and drafts a platform problem report the user sends, posting nothing.
---

DAM runs the user's AI agents in isolated sandboxes on a server.
The `dam` CLI on this machine is how you drive it: everything the DAM web app does has a `dam` command.
You act as the user, with the user's own rights, so treat every command as if the user typed it.

This page describes `dam` CLI 0.3.10.
Before you rely on it, compare that with the CLI you have: see [Match this skill to the CLI](#match-this-skill-to-the-cli).

## Hard rules

1. **You never see a secret.**
   Never ask the user for an API key, token, password, client secret, private key or access key.
   Never read one from a file, an environment variable or the clipboard, and never put one in a command you run.
   When a step needs a secret, follow [Secrets](#secrets): run the command without it, and the user types it on a DAM web page the command opens.
2. **Never touch the user's DAM sign-in.**
   Don't read the CLI's state directory (`~/.local/state/dam/`), and don't print or export `DAM_TOKEN`.
   `dam auth status` is safe: it never prints tokens.
3. **Ask before anything you can't undo, and wait for the answer.**
   Deleting an agent (`dam agent delete`) throws away its sessions, files and memory, `dam connection disconnect` deletes a stored credential that every agent it is granted to loses, and `dam schedule delete` removes a schedule for good.
   When the user asks for one of those, don't run it: say what is lost, ask once whether to go ahead, and end your turn.
   The request is not that answer, however plainly it was put: only their yes to that question, in a later message, is.
   Then run it with `--yes`, which the CLI needs from you because you have no terminal ([Without a terminal](#without-a-terminal) lists those commands).
   Reversible changes you make when they ask, with no second confirmation: renaming or updating an agent, running a task, setting up or changing a schedule, granting a connection.
4. **Approvals and the Terms of Use are the user's to decide.**
   Don't approve or deny a pending request, and don't accept the Terms of Use, unless the user told you to after seeing what is being asked.
5. **Parse `--json`, not tables.**
   Read commands take `--json`, and an empty list is `[]`.
   Table output is for showing to the user.
6. **Only the CLI talks to DAM.**
   Never call DAM's API directly — with curl, a script or anything else — and never reuse the CLI's sign-in to do so.
   See [When the CLI can't do it](#when-the-cli-cant-do-it).
7. **Say who can act as the user.**
   Anyone who can steer a DAM agent uses every connection and satellite it holds.
   Before you bind a channel, grant a connection or satellite, or widen what an agent reaches, check the agent as the [security advisory](references/security-advisory.md) says: choose the safer set-up it names, and tell the user what each change shares.

## Inside a DAM agent

When you are a DAM agent yourself, and `DAM_SERVER` and `DAM_TOKEN` are set in your environment, the CLI is already set up: skip [Set up](#set-up).
`dam` is on your PATH, built from the same commit as the server, and this skill came with it, so it matches the CLI.
`DAM_TOKEN` is a placeholder that your machine's network gateway swaps for a real credential on the way out: it works, and it is not a secret you can see.
Never run `dam auth login` there.

By default that credential is a key of your own: as yourself you act on yourself and on your [sub-agents](#sub-agents), and the platform refuses a command about anything else.
When a command is refused, tell the user what you could not do; never look for another credential.
When the user who owns you has let you act as them, every command acts as that user, yourself included: `dam run`, `dam session show --follow` and `dam file get` work from inside an agent as they do from the user's machine.
To prompt yourself or another of the user's agents, use `dam run <agent> -p "<prompt>" --json`; a sleeping agent wakes for it.
To read or write a file in another agent's home directory, use `dam file get` and `dam file put`.
You have no terminal, so `dam chat` is not for you ([Without a terminal](#without-a-terminal)).

A few commands report work the platform gave you, or ask your owner for something.
Each acts on the agent it runs in, from `PLATFORM_AGENT_ID`, unless `--agent` names another.
`dam kit onboarding checklist`, `tick` and `complete` report a kit's onboarding, and `dam kit report-update` and `dam kit cancel-update` end a Kit Update.
`dam connection request-secret` asks your owner to type a secret ([Secrets](#secrets)), and `dam network propose` proposes a network rule to them ([Network rules and approvals](#network-rules-and-approvals)).
The briefing or skill that needs one says when to run it.
Each needs the permission its work needs on that agent, so a switch your owner turned off refuses it.
`dam chat-form check "$PLATFORM_AGENT_ID" --file <reply>` checks a chat form before you send it (the platform-chat-forms skill).

If the user's instructions say you are the personal assistant this DAM install gave them, also read [the personal assistant's guide](references/personal-assistant.md) before you start on a task they pick or ask for.

## Set up

### Install the CLI

Check with `dam --version`.
If the command is missing, install the CLI with the user's package manager — it needs Node.js 20 or newer (`node --version`):

```sh
npm install -g @dam-agents/cli
```

`pnpm add -g @dam-agents/cli` and `yarn global add @dam-agents/cli` work too.
To update a global npm installation, run `dam update`, then match this skill to it again.

### Match this skill to the CLI

The user's DAM deployment serves the skill that matches its server.
When you know the server's address, install the skill from it, and read it again:

```sh
npx skills add https://dam.example.com -g
```

Then install the CLI version that `dam version --json` gives as `recommendedClientVersion`.
If it finds no skill there, the server is older than that; compare versions instead.

Compare the version at the top of this page with what `dam --version` prints:

- **The same**: this page describes your CLI.
- **The CLI is newer**: reinstall this skill at the CLI's version, `npx skills add 'dam-agents/dam/skills/dam#v<version>' -g`, with the version `dam --version` prints, and read it again.
- **The CLI is older**: update the CLI, then compare again.
  If the newest CLI is still older, this skill came from the repository's `main` branch and describes a CLI that is not released yet: commands and flags here may not exist in yours, or may work differently.
  Trust `dam <command> --help` wherever it disagrees with this page, and tell the user that the skill is ahead of their CLI.
  The first release with this skill is 0.2.24; an older CLI has no skill at its version.

### Point it at the server

`dam auth status --json` lists the servers the CLI has signed in to, which one is active, and whether each session is `valid` or `expired`.
If none is configured, ask the user for the address of their DAM deployment (the URL they open the web app at) — it is not a secret.

To make another saved server the active one, without signing in again:

```sh
dam auth switch https://dam.example.com
```

It takes the URL with or without a trailing slash, or just the host name.
A server the CLI has not signed in to exits with code 2 and lists the saved ones: sign in there with `dam auth login --server <url>`.
When the session there expired, the server still becomes active, and the command says to run `dam auth login`.
For one command against another saved server, without changing the active one, add `--server <url>` to that command.

### Sign in

The CLI handles sign-in; the user approves it in their browser.

```sh
dam auth login --server https://dam.example.com
```

The command prints a URL and a short user code, opens the browser, and waits until the user approves.
Show the user the URL and the code, and tell them to approve it.
If the browser can't open here, add `--no-browser`.
The server is saved as the active one, so later commands don't need `--server`.

When the saved session still works, `dam auth login` refuses without a terminal; add `--force` only when the user wants to sign in again.
If any command later says the session expired, run `dam auth login` again: an expired session does not count as signed in, so it needs no `--force`.
`dam auth status` marks such a session `session expired`.
If `dam auth login` still answers "already logged in" while other commands say the session expired (an older CLI does), run `dam auth login --force`.

### Check the version

`dam version --json` shows this CLI's version, the server's, the CLI version the server recommends, and the latest CLI on npm.
When `upToDate` is `false`, update the CLI.
When the CLI is older than the server recommends, commands warn and carry on; when it is older than the oldest version the server accepts, commands exit with code 3.

### Terms of Use

If a command fails with "Terms of Use acceptance required", show the user `dam terms show` and let them decide.
Run `dam terms accept --yes` only after the user says they accept.

## Secrets

Some commands store a credential on DAM: a model provider key, an API key or header value, an OAuth client secret, a GitHub App private key, object storage keys, a new DAM API key.
The credential must go from the user to DAM without passing through you.

For `dam connection connect` and `dam connection update`, the user types the secret on a DAM web page:

1. Run the command yourself, with every input except the secret.
2. The CLI opens a DAM page in the user's browser and waits; with `--no-browser` it prints the link instead, and you show the user that link.
   Tell the user to sign in as themselves, check what the page shows — the connection, its type and every host the secret is sent to — and enter the secret there.
3. The command ends when the user saves (exit `0`; `--json` gives the connection's ID), cancels, or lets the link expire after ten minutes (exit `1`).
   Run it again for a new link.
4. Read the `check` in the `--json` output before you tell the user the connection is ready.
   These connections are checked when they are saved: a GitHub token (`github-pat`, `github-enterprise-pat`, on an install that offers tokens), a GitHub App (`github-app`, `github-enterprise-app`), a Kubernetes token, and a model provider key.
   `"status": "passed"` names the `account` when the check can tell it, so tell the user which account it is.
   A model provider check names it only where the provider tells it: an Anthropic OAuth token's email and organization, an Anthropic or OpenAI key's organization, an IBM LiteLLM or Bob key's user, a Bedrock key's AWS account.
   It may still come without an `account`: then tell the user the key works but you can't tell whose it is.
   A GitHub App's `account` is its bot (`<app>[bot]`), `installedOn` the user or organization it is installed on, and `repositories` the repositories it reaches (`repositoriesTruncated` when there are more): tell the user these.
   When `expiresAt` is set, tell the user when the token expires; the CLI warns when that is within a day.
   A Kubernetes token's `account` is the user it acts as, such as `system:serviceaccount:<namespace>:<name>`.
   `"failed"` or `"unchecked"` means the user saved it anyway after a warning: tell them the `reason` and that agents using it may be refused, and offer `dam connection update` to replace it.

The page takes a multi-line key (a GitHub App private key in PEM) as well, so don't build a `--private-key "$(cat …)"` command.
If the page warns that the secret will go to a host the template does not use, tell the user to cancel unless they asked for that host.

A command can't open the page for some secrets; then print the command for the user to run **in a terminal of their own** — not through you, and not with an in-chat shell such as a `!` prefix, which shows the output to you and has no hidden prompt — wait for them to say it is done, and check the result yourself, for example with `dam connection list --json`:

- **The user prefers a terminal**: the command with `--prompt` asks at a hidden prompt.
- **An optional secret** (the client secret of the user's own OAuth app, or the header value of an MCP server with no auth) is not asked for: tell the user which flag to add, and let them type it.
- **A new DAM API key** (`dam auth token create`) is printed once on stderr to whoever runs the command, so the user runs it.

If a command stops with `error: missing required input(s): --value` or similar, the CLI could not open the page there: switch to the terminal steps above.
Don't put secrets in `dam agent create --env` either.
A custom header connection keeps the credential out of sight and can still hand it to the DAM agent as an environment variable (`--env-name`).

When you are a DAM agent and need a secret yourself, never ask for it in the chat.
`dam connection secret-options` lists the templates you may ask for and your connections that hold a secret.
`dam connection request-secret --template <id> --name <name>` asks for a new connection, and `--connection <id>` for a new secret on one of yours.
It prints a one-time link for your owner, valid for ten minutes, and a request id: hand the link over, and `dam connection secret-status <request-id>` says when it is saved.
You never see the secret, and a connection the page makes is granted to you.

Connections that sign in through a browser need no secret from anyone, so you can run them yourself: `dam connection connect <provider>` and `dam connection reauth <connection>` open the browser for the user to consent, and wait.

## Addressing agents

Every command that targets an agent takes an **agent ref**: either its name or its ID (`agent-` followed by 16 hex characters).
Names match exactly and case-sensitively.
A ref that matches nothing or more than one agent exits with code 5; list the agents with `dam agent list --json` and use the ID.

## Without a terminal

Your shell has no terminal attached, and the CLI behaves accordingly:

- These commands need `--yes`, because the CLI would otherwise ask at a prompt you cannot answer:
  `dam agent delete`, `dam connection disconnect`, `dam schedule delete`, `dam import`, `dam skill source remove` and `dam satellite rm`;
  `dam network create`, `dam network update`, `dam network revoke` and `dam network copy` when the change restarts the agent's network gateway, and `dam network apply-preset --preset all`.
  The deletes and disconnects among them also wait for the answer hard rule 3 makes you ask; the rest run when the user asks.
  `dam terms accept` needs `--yes` too, and only after the user accepts (hard rule 4).
- `dam chat <agent>` opens a chat with the agent in the user's own terminal; it needs one, so offer the command to the user instead.
  `dam run` is the way in that needs none.
- A prompt the CLI would show a person becomes an error that names the flag to pass.

## Common tasks

Run `dam <command> --help` for every flag; it is the authority when it disagrees with this page.

### Look around

```sh
dam agent list --json
dam agent get my-agent --json
dam outage list --json
dam template list
dam kit list
dam connection list
```

The [diagnosing an agent](references/diagnose-an-agent.md) reference says how to read a failure, and [reporting a platform problem](references/diagnose-an-agent.md#8-reporting-a-platform-problem) how to draft one.

### Create an agent

```sh
dam agent create my-agent --wait --json
```

- `--template <id>` picks a template from `dam template list`; without it the deployment's default is used.
- `--provider <connection>` picks the model provider connection; without it the user's preferred one is used.
  `dam connection list --providers` lists the model providers: the PROVIDER column names each one's alias and the harnesses that run on it, and marks the preferred one (`provider.preferred` in `--json`).
  With `--provider`, the agent holds that provider alone (plus nothing else unless you name it), starts on a harness that provider runs — the harness of the user's default for new agents when the provider runs it, else the deployment's default harness, else the first the provider runs — and its chat default is the platform's preferred model of that provider for the harness, once the provider has listed its models.
  Without it, the preferred one is the provider of the user's default for new agents (a profile or their own harness, provider and model, picked in Settings › Providers; with none picked, the deployment's base default), which may be a shared provider, and the agent starts on that default's model and harness; with no such default it is the first provider the default harness runs on.
- `--harness <name>`, `--model <provider>/<model id>` and `--setting <id=value>` choose what the agent starts on, with the same meaning as on `dam agent update`; the model must be one a granted provider offers on that harness, else the create is refused before anything is made.
  To give the user exactly what they asked for, pass all of them in the one create: `dam agent create my-agent --provider <connection> --harness claude-code --model anthropic/<model id> --wait --json`.
- The create output says what the agent starts on: a `Starts on:` line with the harness and model (`startsOn` in `--json`: `harness`; `model`, or `null` for the automatic model; and `providers`, each granted provider with its `connectionId`, the `harnesses` it runs and `source`, what chose it — `named` for one you named, `profile` or `default` for the default for new agents (a profile, or values), `kit` for the starter kit's providers list, `template` for the template's, `harness` for the harness's provider order).
  Without `--provider` it also names the provider it chose and why (`defaultProvider` in `--json`, with the same `source`, and `profile` with its name (`null` for values), model and harness, or `null` unless `source` is `profile` or `default`).
  A `warning:` on stderr means no provider you named runs the harness the agent starts on, with the `dam agent update` that fixes it.
  Tell the user what it says rather than assuming.
  If `dam connection list --providers` lists none, the user connects one first ([Secrets](#secrets)); `dam connection templates --providers` lists the kinds there are.
  To change the providers or the default model later, see [Models and harnesses](#models-and-harnesses).
- `--wait` returns once the agent is running, and stops early on an error or when there is no room to start it.

### Sub-agents

A sub-agent is an agent made under another one, its parent, to hand work to.
An agent makes one only while its owner has turned on its `create-sub-agents` switch ("Create and delete sub-agents", see [Connections](#connections)), which a new agent does not have; no Settings switch or feature turns it on, so when the create is refused, ask your owner for that switch.

```sh
dam agent create tester --parent builder --description "Runs the tests" --wait
dam agent list
dam agent update tester --name checker
dam agent delete tester --yes
```

- `--parent <agent>` names the parent, by name or id.
  When you are a DAM agent, you make sub-agents only under yourself: pass `--parent "$PLATFORM_AGENT_ID"`.
- With `--parent`, the create takes `--description`, the avatar flags, `--harness`, `--model`, `--wait`, `--timeout` and `--json`, and refuses every other flag.
  The sub-agent runs on its parent's template.
  It starts with one model provider its parent holds, and with DAM's own connection when its parent holds it.
  It holds no other connection of its parent's and no network rule; its parent grants it connections and network rules the parent holds.
  A request of a sub-agent goes out only when its parent's network rules allow it too.
  Where the parent's rules say nothing of it, the user is asked once for both, and an allow opens it for the parent too; a deny of the parent refuses it without asking.
- Sub-agents are one level deep: a sub-agent makes none.
  An agent holds at most ten, unless the operator changed the limit; the refusal says so.
- `dam agent list` shows a PARENT column when one of the agents listed is a sub-agent.
  An agent lists itself and its own sub-agents.
- A parent, its owner and its editors rename and delete a sub-agent.
  An agent never renames or deletes itself, its parent or another sub-agent of its parent.
- Deleting an agent deletes its sub-agents: name them when you ask the user whether to go ahead (hard rule 3).
- A sub-agent's model calls count toward its parent's spend limits, whatever limit the sub-agent has.
  A parent sets a daily limit on its sub-agent, no higher than its own: `dam spend limit set tester --usd 2`, and `dam spend limit clear tester` removes it.
  The platform refuses a limit on any other agent and a higher one; the user, signed in, sets those.
  Only the user continues past a limit.
- A parent grants its sub-agent a connection the parent holds itself: `dam connection grant tester --connection github`.
  The sub-agent holds it as the parent holds it: the same scope and tool access, which follow the parent's when they change.
  It loses the connection when the parent does.
  The platform refuses a connection the parent does not hold, from anyone; the user grants it to the parent first.
  `dam connection revoke tester --connection github` takes a connection from the sub-agent, whoever gave it, a model provider too.
  With an agent's key, a name is read among the connections the parent holds, which `dam connection list <agent>` shows.
- A parent copies its own network rules for one host to its sub-agent, the denies with the allows: `dam network copy tester --host api.example.com`.
  The platform refuses a host the parent has no rule for, a wildcard host, and a copy that would lift a deny the sub-agent holds or change one of its rules.
  A parent writes no network rule in its own words, on a sub-agent or on itself; `dam network revoke <rule-id>` removes an allow rule from its sub-agent, never a deny and never the platform's own rule.
- Show the user a sub-agent: paste the line the CLI printed for it, unchanged, into your reply.
  `dam agent create --parent` ends with `[<name>](platform://agent?id=<agent-id>)`, and `dam run` ends stderr with `[<name>](platform://agent?id=<agent-id>&session=<session-id>)`.
  The chat shows that line as the agent's card, with its name, avatar and state, and a click opens its chat, on that session when the link names one.
  Never write the link yourself or change it; `--json` prints none.
- A parent drives its sub-agent's work as its own: `dam run tester -p "Run the tests"` hands it a prompt and prints its answer, `dam session list tester` and `dam session show tester <session-id>` read what it answered anyone, `dam file get` and `dam file put` read and write its files, and `dam agent sleep`, `wake` and `restart` stop and start it.
  A sub-agent starts on its parent's tool approval, copied when it was made, as every session that picks none does.
- When you are a DAM agent, you enter a sub-agent's machine with `ssh sub-<agent-id>`; `scp` and port forwards work the same way.
  Each connection opens on a one-time ticket the platform gives your own key, which the SSH helper asks for with `dam agent link-ticket`: you never run it yourself.
  The platform refuses a ticket into any machine that is not your sub-agent's or your App's.
- An App you make is your sub-agent too, and counts toward the same limit: see [Apps](#apps).
- Only a person disables and enables an agent: as an agent, `dam agent enable` on a sub-agent is refused.

### Apps

An App is a sandbox an agent makes to run software, such as a pull request's build, for people and other agents to open at an address of its own.
The owner turns Apps on in the web app's Settings, and turns on the agent's `apps` switch ("Manage its Apps", see [Connections](#connections)), which a new agent does not have; until both are on `dam app create` is refused.

- `dam app create pr-42 --endpoint app:3000:/healthz --start 'docker compose up -d'` makes one: each `--endpoint` is `name:port`, with the path that answers once it is ready, and gets its own address.
  `--expires 48h`, `7d`, a date or `never` sets when it is deleted, a week by default; `--idle-timeout 4h` or `never` how long it may sit idle before it sleeps.
  It prints the App's id, its addresses and `ssh app-<name>`.
- Inside a DAM agent the Apps are your own; elsewhere name the agent with `--agent <agent>`.
- `dam app list` shows your Apps and the ones other agents' owners shared with you; you see how many people may open each, never who.
  Only people decide that, in the web app.
- A restricted agent's App is seen by people only in that agent's browser panel in the web app: its addresses answer no person's own browser or tool.
  Show it with a `platform://browser` link to its address (the `agent-browser` skill says how); a plain link to it lands in the panel too.
  Its owner shares the agent itself, not the App.
- `dam app update pr-42 --expires never` publishes it; `--idle-timeout`, and `--ready app=/healthz` or `app=` to drop the path, change the rest.
  The owner changes them too, and the last change wins.
- `dam app wake pr-42` wakes it, and `dam app delete pr-42` deletes it with its disk.
- Enter it with `ssh app-<name>`, which wakes it first; `scp`, port forwards and `docker save IMAGE | ssh app-<name> k3s ctr images import -` work.
- It starts with no connections and no network rules, so it reaches no host at first.
  Copy your rules for a host to it with `dam network copy <app-id> --host api.example.com`, and grant it a connection of yours with `dam connection grant <app-id> --connection github`.
  Its network approvals are its own, named after it.
  Where your network rules say nothing of a request, the user is asked for both of you, and a deny of yours refuses it.

### Starter kits

A starter kit is a proven way of working that an agent is created from, or that is applied to an agent later: it brings its own setup, skills and network rules, and asks for the connections, channels and schedules the job needs.
A kit is not a template.
A template (`dam template list`) is only the image an agent runs; when the user asks which kits there are, answer with `dam kit list`, never with templates.

```sh
dam kit list
dam kit show research --json
dam agent create my-desk --kit research --connection github --json
```

- `dam kit show <kit>` lists what the kit sets up (`seeds`) and what the user sets up (`needs`).
  Each need is marked `required` or not, and carries the `dam` command that sets it up.
  Show the user both lists before they pick the kit.
- `<kit>` is the `ref` that `dam kit list --json` gives, or the address of a GitHub repository that holds a kit.
  Nobody on the server reviewed a kit from a repository: show the user its install command and environment from `dam kit show` and create from it only once they agree.
  Pass the full commit `dam kit show` printed as `--commit <sha>`; create refuses when the repository has moved on since, so run `dam kit show` again and check what changed.
- A required connection the user does not have yet is made first ([Secrets](#secrets)), then passed with `--connection`.
  When the user has exactly one connection a required need accepts, `dam agent create --kit` grants it without being told, as the web app does.
  When they have several it accepts, such as GitHub connections each scoped to another repository, `dam kit show` names none of them: pick, with the user, the one scoped to the repository the kit will work on, or make one that is, and pass it with `--connection`.
- `--slack-channel <channel-id>` binds a Slack channel at create, `--skip-schedule <name>` leaves out one of the kit's schedules, and `--template <id>` picks the template for a kit that brings no image.
- `--json` returns `steps`: what is left to set up, each with `done` and the `command` that does it.
  `done: null` means not checked: without `credentials:read` the CLI cannot read which connections meet a need, so ask the user before setting up another one.
  Work through the steps that are not done, with the user.
  Most kits open a first session that asks the user for what the kit needs: find it with `dam session list <agent>` and relay the user's answers with `dam run <agent> --session <session-id> -p "<answer>"`.
- Read `dam agent get <agent>` after the create, and put the harness and model its chat `DEFAULT` names and the `PROVIDERS` it granted into your reply: a kit's providers list can land the agent on another harness and provider than the user's default for new agents, which the create output's `defaultProvider` says with `"source": "kit"`.
  For example "I've made it, and it runs on Claude Code with Opus through the IBM proxy."
  A model or provider it has not read yet is one you say you can't see yet, never one you guess, and you switch it to the user's default only when they ask.

`dam agent get <agent>` names the kit an agent came from (`STARTER KIT`, and `starterKit` in `--json`) and whether a newer version of the kit is out (`KIT UPDATE`, and `kitUpdate.state` in `--json`: `available`, `pending`, `skipped`, `onboarding`, `unreachable` or `up-to-date`).
`dam kit changes <agent>` shows what the newer version changes.
`dam kit update <agent>` takes it: the agent opens a session of its own that brings its setup up to date and asks the user about each change, so relay that session as above.
`dam kit skip <agent>` keeps the current version until the next one is out.

When the user wants a kit on an agent they already have, apply it there rather than creating a new agent, which would lose the agent's Slack channels, artifact links and sharing:

```sh
dam kit apply my-agent research --connection github --json
```

- It takes the same `--commit`, `--connection`, `--slack-channel` and `--skip-schedule` as `dam agent create --kit`, and returns the same `steps`; the connections the agent already holds count toward the kit's needs.
- It refuses an agent that already has a kit (take its newer versions with `dam kit update`), a kit that runs on its own image (only a new agent gets that), a kit schedule named like one the agent has (pass `--skip-schedule`, or rename the agent's), and a kit env variable the agent sets to another value.
  Nothing changes on a refusal.
- `kept` (and a `warning:` line each) names what only a create sets and the agent keeps: its storage size, harness, egress preset or default model.
  Tell the user, and offer `dam agent update <agent> --harness <harness>` or `--model <provider>/<model>` where the kit asks for another.
- The kit's repository never overwrites the agent's files.
  An agent that already runs the kit's definition, a checkout of the kit's repository, keeps it as it is, and `dam kit update` then brings it up to date.
  A home that already holds one of the repository's files, a work directory that is not empty, or a checkout of another repository refuses the apply with the paths or repository it found: tell the user, and apply again once they moved those aside.
- A kit that opens a first session holds every schedule of the agent, its own included, until that onboarding finishes: say so, and relay that session first.
- `dam kit update` then works on the agent as on one created from the kit.

### Give an agent work

```sh
dam run my-agent -p "Summarise the open pull requests"
```

The answer streams to stdout, and stderr ends with the reason the turn stopped, the session id, as `session: <id>`, and the agent's link for your reply (see [Sub-agents](#sub-agents)).
For a long prompt, use `--prompt-file <path>` (`-` reads stdin).
To continue the same conversation, pass that id as `--session <id>`.
`--json` prints one object on stdout at the end instead of streaming: `{ status, sessionId, stopReason, text }`.

For long work, start it and come back later:

```sh
dam run my-agent -p "Run the full test suite and report" --async
dam run get my-agent <session-id> --wait
dam run cancel my-agent <session-id>
```

`--async` prints only the session id on stdout (with `--json`, `{ status: "pending", sessionId }`).
A run that outlasts `--timeout` keeps going on the agent, and the CLI prints its session id so you can check it with `dam run get`.

A new run starts on the agent's default harness and model.
To choose for one run, pass `--harness`, `--model` or `--setting`; see [Models and harnesses](#models-and-harnesses).

### What is my agent doing?

```sh
dam session list my-agent
dam session list my-agent --running
dam session show my-agent <session-id>
dam session show my-agent <session-id> --follow
dam session current
```

`dam session list` finds the session; `--json` marks the one whose turn runs with `running: true`.
`--running` keeps only those, and the session the command runs in is marked `*`, `current: true` in JSON.
`dam session show` prints when the running turn started and how long it has been going, then the session's messages and tool calls, newest last: each tool call with its tool, a summary of its command or input, its status and its duration.
It works for every session: one a person drives, one from Slack or Telegram, or one a schedule started.
`dam session current`, run inside an agent's session, prints that session's id, from the variable its harness sets; `--json` also names the variable.
`--json` prints one object, `{ session, turn: { running, turnStartedAt, turnElapsedMs }, steps }`.
`--follow` keeps printing new steps and the end of the turn until you stop it (Ctrl+C); with `--json`, one object per line.
A long tool call is often the reason a turn is slow: look at its duration, or at the one still `in_progress`.

As an agent, you name and steer your own sessions with your own key:

```sh
dam session rename "$PLATFORM_AGENT_ID" --title "Nightly report"
dam session send "$PLATFORM_AGENT_ID" <session-id> "The plan changed: stop after the tests."
```

`dam session rename` without a session id names the session you run in; `--clear` drops a title set earlier.
`dam session send` queues a message from your session into another chat session of yours.
A running session takes it at its next steer point, and an idle one starts a turn with it.
Its answer stays there; a message not delivered within an hour comes back to you as a notice.
It goes only into a session of the agent you name, and names a sender only when that sender is one of the same agent's sessions.
Your own key lists your sessions but does not use them, so `dam session show` on yourself is refused.

### Models and harnesses

Every session of an agent runs on a **harness** (the coding agent inside it, such as `claude-code` or `codex`) and a **model** from a **model provider** connection granted to the agent.
The agent keeps a default for each kind of session: chat (also `dam run`), channel (Slack and Telegram) and scheduled.
A channel or scheduled default that is not set is the same as chat.

```sh
dam agent get my-agent --json
dam agent models my-agent
dam agent update my-agent --model ibm/gpt-5.5
dam agent update my-agent --harness codex --model openai/gpt-5.5 --setting effort=high
dam run my-agent -p "Review the diff" --model ibm/gpt-5-mini
```

- `dam agent get` shows the granted providers, the harnesses and the defaults; under `--json` they are in `models`.
  A default with a `null` model, or "not set" in the table, runs on the automatic model: the platform's preferred model for that harness among the agent's providers.
- `dam agent models` lists the models the agent's providers offer for its default harness (`--harness` for another), named the way `--model` takes them: `<provider>/<model id>`.
  A provider that has not listed its models yet is named in a note; ask again in a minute.
- `dam agent update` changes only what you pass.
  `--provider <connection>` grants a model provider and `--remove-provider <connection>` takes one away; `dam connection list` names them.
  To swap a provider for another one of the same alias, pass both in one update: each default on the removed provider moves to the new one when it offers the same model, and a `note:` names each default that moved (`defaultMoves` in `--json`).
  A default that cannot move gets a `warning:` and runs fail until you set a new model with `--model` (with `--kind` for a channel or scheduled default).
  `--kind channel` or `--kind scheduled` changes that default instead of chat's, and `--same-as-chat` makes it follow chat again.
  `--tool-approval ask|auto|bypass` sets how every session of the agent approves tool calls unless the session picked its own, channel turns and schedule fires included, and `default` removes it.
  `bypass` runs every tool unasked, so set it only when the user asks for it.
  Changing the agent's defaults is a change to the user's agent, so ask first unless the user told you to.
- `dam run` with `--harness`, `--model` or `--setting` chooses for that one run and leaves the defaults alone.

A run never fails for lack of a saved model: with none saved, or one its provider no longer serves, it takes a model from the agent's providers.
When a run fails because the agent has no model provider that serves it, run `dam connection list`; grant one the user already has with `dam agent update my-agent --provider <connection>`, or have the user connect one ([Secrets](#secrets)).

### Name and avatar

```sh
dam agent avatars
dam agent update my-agent --name "Release helper"
dam agent update my-agent --avatar compass
dam agent update my-agent --avatar-default
```

- `dam agent avatars` lists the built-in characters and which ones the user unlocked; a character unlocks when the user finishes a Getting Started task in the web app.
  `--avatar` takes an unlocked character; the built-in characters are the only avatars there are.
- `--avatar-default` goes back to the character picked from the user and the agent's name.
- `dam agent create` takes the same avatar flags, and `dam agent get` shows the avatar.

### Files

```sh
dam file list my-agent -R
dam file get my-agent work/reports/summary.md --stdout
dam file put my-agent ./data.csv work/inputs/data.csv
dam import my-agent ./project --yes
```

Paths are relative to the agent's home folder; an agent, and an App's start command, run in its `work/` folder.
`dam import` merges local files and folders into the agent's `work/` folder.

### Artifacts

```sh
dam artifact list --json
dam artifact get <artifact-id> --json
dam artifact download <artifact-id> -o report.md
dam artifact create report.md --title "Weekly report" --icon 📈 --json
dam artifact update <artifact-id> report.md --json
dam artifact delete <artifact-id>
dam artifact data set <artifact-id> data/costs.json=./costs.json
dam artifact folder list
dam artifact share <artifact-id>
dam artifact share <artifact-id> --add ada@example.com --add bob@example.com
dam artifact share <artifact-id> --remove bob@example.com
dam artifact share <artifact-id> --add-agent agent-1a2b3c
dam artifact share <artifact-id> --public
dam artifact share <artifact-id> --private
```

`create` publishes a file as a private artifact, and `update` with a file publishes a new version behind the same link; `get --json` carries a text artifact's source, and `download` saves any artifact's bytes.
`list` and `create` act for the agent `--agent` names, or inside a DAM agent for that agent itself; a person at their own machine who names none lists their whole library.
Inside an agent, a new version records the session it was published from; `--session <id>` names another of the agent's sessions.
`data` reads and writes the page data of an interactive page, and `folder` manages the user's folders.
`dam artifact delete` removes every version, the page data and the share link for good.
Without flags, `dam artifact share` only shows who can open the artifact: its level, its link, its viewers and its agents.
`--add-agent` lets another agent, of any owner, read it, and `--add-agent-editor` lets it publish new versions too; only a person signed in uses them.
`--add` gives people access by email and makes the artifact restricted, so only the user and its viewers can open the link once they sign in with that address.
`--remove` takes people off the list and keeps the level, `--public` opens the link to anyone with no sign-in, and `--private` closes the link of a public artifact.
A restricted artifact stays restricted: only the user makes it private or public, in the web app's Share dialog.
Sharing sends the user's work to new people, so add only the people the user names, and say who you added.
An interactive page's viewers can send its agent prompts, so the user adds them in the web app's Share dialog; the command can only remove them.
Only the user makes an interactive page public, also in the Share dialog: anyone with the link then gets a snapshot of the page, never the live page.
Inside a DAM agent, `DAM_TOKEN` reaches the server as an API key, so there `share` only makes an artifact public or private, never touches a restricted one, and `folder` is refused.
Tell the user to name viewers in the web app's Share dialog instead.
The `platform-artifacts` skill says how a DAM agent publishes and links its artifacts, and how it builds an interactive page.

### Lifecycle

```sh
dam agent restart my-agent --wait
dam agent sleep my-agent
dam agent wake my-agent
dam agent disable my-agent
dam agent enable my-agent
dam agent delete my-agent --yes
```

`dam agent sleep` puts the agent to sleep until its next use wakes it, and `dam agent wake` wakes it now; neither enables a disabled agent.
`dam agent disable` stops the agent and keeps everything from starting it — chat, channels, schedules — until `dam agent enable`; nothing is deleted, so it is the quick way to take an agent out of service.

`dam agent delete` deletes the agent with everything in it, so say what will be lost and ask whether to go ahead; pass `--yes` only after the user says yes (hard rule 3).

### Schedules

```sh
dam schedule create my-agent --name nightly --task "Check the dashboards" --daily 22:00
dam schedule create my-agent --name standup --task "Summarise" --every 30m --weekdays MO,WE,FR
dam schedule create my-agent --name notes --task "Prepare the notes" --once --at "2026-10-01 08:30"
dam schedule list my-agent --json
dam schedule update <schedule-id> --every 1h
dam schedule disable <schedule-id>
dam schedule delete <schedule-id> --yes
```

A schedule that only checks whether something changed should carry `--precheck <command>`: it runs in the agent's workspace before each occurrence, exit `0` runs the task, exit `1` skips it at no cost, and any other exit runs the task anyway.

### Connections

In the web app, this is **Settings › Connections**, and the ones an agent may use are on its own page under **Connections**.

```sh
dam connection templates
dam connection list my-agent
dam connection grant my-agent --connection github
dam connection revoke my-agent --connection github
dam connection default my-agent --connection github-work
```

A connection belongs to the user; granting it lets one agent use it.
An agent that holds several GitHub accounts on one host, or several Object Storage connections, acts as one of them by default: `dam connection list my-agent` marks it in the DEFAULT column (`default.active` in `--json`), and `dam connection default` picks another.
Creating one, rotating its credential, and removing it are `dam connection connect`, `dam connection update` and `dam connection disconnect`; read [Secrets](#secrets) before the first two.
`dam connection disconnect` can't be undone: ask first, and pass `--yes` only after the user says yes (hard rule 3).
Without `--yes` it names the agents that would lose the connection.

A GitHub sign-in (`github`, `github-enterprise`) or a GitHub App installation (`github-app`, `github-enterprise-app`) holds the credential and is connected whole.
What an agent reaches through it is the scope on that agent's grant: an account, repositories and permissions.
`dam connection list` shows each sign-in or installation, with `"isParent": true` in `--json`, and `dam connection list <agent>` shows in SCOPE what that agent reaches through it (`grantScope` in `--json`, `null` for full access).

Choose what an agent reaches when you give it the sign-in or installation:

```sh
dam connection connect github
dam connection connect github-app --app-id 123456 --installation-id 987654
dam connection scope github --json
dam connection scope github --agent my-agent --account acme --repositories api,web --permissions contents:read,pull_requests:write
dam connection scope my-app --agent my-agent --repositories api
dam connection scope github --agent my-agent --json
```

`dam connection connect github` connects the sign-in and shows what it reaches; no agent holds it yet.
`dam connection scope <sign-in or installation> --agent <agent>` with the scope flags gives that agent the sign-in or installation with that scope in one step, or changes the scope of an agent that holds it; with no flags it shows what the agent reaches.
`dam connection grant <agent> --connection <sign-in or installation>` gives the agent everything it reaches: every account, repository and permission.
`--full-access` with `--agent` does the same for an agent that holds it with a scope.
Setting a scope needs the user signed in: from inside a DAM agent it is refused, so print the command for the user to run.
Giving any agent a Slack connection needs the user signed in too, whatever key you hold, with `dam connection grant`, `--connection` at a create or a kit apply alike.
Print the command for the user to run, or link the agent's **Connections** page.
Taking one back with `dam connection revoke` needs nobody signed in.
Use either only when the user asks for that, and tell them what it reaches.
`dam connection list <agent>` marks such a grant `FULL ACCESS`.
When you are an agent and ask for a GitHub App installation for yourself, name what you need with `--repositories` and `--permissions` on `dam connection connect github-app`: your owner sees it on the page where they enter the key, and you are given the installation with that scope.
An install may still list a connection that an earlier release made from a sign-in or installation, under it and with a `parentId`.
The platform turns each one into a grant with the same scope, and nothing changes one any more.
While one is there, a name it shares with its sign-in means that connection: name the sign-in or installation by its id.

`dam connection connect <mcp-url>` takes `--client-id` and `--client-secret` for the user's own OAuth client with `--auth oauth`, and `--header-name` with `--value` for a header with `--auth none`.
Any other input flag fails, `--value-format` too, and so does a header name without its value.

Each agent that holds an MCP connection has its own tool access to it, which the platform enforces for every harness, and a change for one agent never reaches another.
Each tool has a rule: `allow` lets the call through, `ask` holds it until someone approves it, and `block` refuses it.
`--read` sets the rule of the tools that read, `--write` the rule of every other tool, also one the server's list does not name, `--tool <name>=<rule>` gives one tool its own rule, and `--reset-tool <name>` drops that rule again; a flag you leave out keeps that part.

```sh
dam connection scope slack-account --agent standup
dam connection scope slack-account --agent standup --write ask --tool slack_add_reaction=allow
dam connection tools slack-account --agent standup
```

`dam connection list <agent>` shows each grant's access in SCOPE (`grantToolAccess` in `--json`), `dam connection tools <connection> --agent <agent>` prints each tool with its rule for that agent, and `dam connection grant` prints what the agent starts with.
With tool access per agent on, a new grant starts with the stricter of the connection's tool mode and the safe start.
The safe start allows reads, and blocks writes on a Slack Account or asks before them on any other MCP connection.
An MCP server connected with no auth has no tool access to set: the gateway does not read its requests, so every call passes.
Tool access per agent is an experimental feature: while it is off for the user, `--agent` can neither show nor set it, and `scope --mode` sets the tool mode of every agent that holds the connection.

The connection also has a tool mode: `allow-all` lets every tool call through, `read-only` lets through only the tools that read and refuses the rest, and `needs-approval` lets the tools that read through at once and holds every other tool call until someone approves it.
A mode you set applies to the agents that hold the connection now, and drops their own access.
An agent granted the connection later gets the mode while tool access per agent is off, and the stricter start above while it is on.
`dam connection connect <template-or-url> --mode <mode>` sets the mode at connect, `dam connection scope <connection> --mode <mode>` changes it, and `dam connection scope <connection>` shows it.
`dam connection tools <connection>` lists the server's tools, grouped into read and write tools, and `--refresh` reads the list again.
Pass `--mode allow-all`, `--write allow`, or `--tool <name>=allow` for a tool that writes, only when the user asks for it, and tell them that anyone who can talk to the agent can then post and change things as them.
`needs-approval` is an experimental feature; the server refuses it while the feature is off for the user.

`dam connection scope <sign-in or installation> --agent <agent>` with no flags changes nothing: it shows what that agent reaches, and `dam connection scope <sign-in or installation>` shows, under `available`, the accounts, repositories and permissions you can choose from.
A flag you leave out keeps that part of the agent's scope.
Through a sign-in an agent reaches one account, given with `--account`; when the app is installed on one account only, you can leave it out.

On the platform's own connection, `dam connection scope <connection> --agent <agent>` shows whether that agent acts as the user or as itself, and as itself which switches of its own key are on.
`--switch-off <switch>` and `--switch-on <switch>` change the switches named and keep the rest, and `--all-switches-on` turns them all on; reading is always on, and a switch added later stays off until the user turns it on.
A new agent has every switch but `create-sub-agents` and `apps`: making sub-agents and Apps is off until the user turns it on.
An agent made before the switches keeps `create-sub-agents` only when it has a sub-agent, and `apps` only when it has an App.
Only the user, signed in, changes them: when you are an agent refused a call for its scopes, ask your owner.

`dam connection disconnect <sign-in-id>` removes the sign-in or installation, and takes it from every agent that holds it.
Without `--yes` it names those agents: show the user that list before you pass `--yes`.
`dam connection reauth <sign-in>` signs in again, which renews the token of every agent that holds it.
An installation's private key is replaced with `dam connection update <installation-id>`.

When a DAM agent's calls with a connection fail, for example GitHub answers `401 Bad credentials`, check the stored credential before you look elsewhere:

```sh
dam connection test github-pat --json
```

It exits `0` when the check passed and `1` when it failed or could not run, with the `reason` in `check`; the result also shows in `dam connection list --json`.
A token or key that expired or was revoked is replaced with `dam connection update`.

### Network rules and approvals

A DAM agent reaches outside hosts only through rules, and asks the user when it hits one it has no rule for.

```sh
dam network list my-agent
dam network create my-agent --host api.example.com --yes
dam approval list --json
```

`dam approval approve <id>` and `dam approval deny <id>` answer a pending request.
For a network request they write a permanent rule for its host, method and path unless you pass `--once`, which answers only this one request.
A request marked `also for its parent` is a sub-agent's, for something its parent is not allowed either: approving it allows both, so say so to the user.
A request to go past a spend limit is an approval too: approving it allows one more limit amount of spend today.
A rule a DAM agent proposed ahead of need is one too: approving it writes that rule, denying it writes none.
As an agent, propose a rule you will need, such as for a job that runs while nobody watches, with `dam network propose <host> --reason "<one sentence>"`.
`--method` and `--path` default to `*`, and without `--port` it covers only 443 over TLS or 80 over plain HTTP.
`dam network proposal-status <id>` says pending, allowed, declined or expired; only your owner's verdict writes the rule.
Show the user what the request is and act only on their answer (hard rule 4).

### Channels

```sh
dam channel available
dam channel list my-agent
dam channel slack connect my-agent --channel-id C0123ABCD
dam channel slack-dm status
dam channel slack-dm connect my-agent --purpose "your Friday draft"
dam channel slack-dm disconnect my-agent
dam channel telegram bot --json
```

A Telegram chat is bound from inside the chat with the bind command, not from the CLI.
When the user asks to connect an agent on Telegram, run `dam channel telegram bot --json` and send them its `link`, the bot's `https://t.me/<username>` page, with the steps: for a private chat, open the link and press **Start**; for a group, add the bot to it and send `/bind` there, which only a group admin can; then follow the link the bot posts and pick the agent within about 10 minutes.
When `enabled` is false, Telegram is off on this install; when `link` is null, the server does not know the bot's name yet: tell the user that, and point them to the agent's **Channels** settings in the web app.
Everyone in a bound channel steers the agent with its connections: check the agent first, as the [security advisory](references/security-advisory.md#check-before-you-share) says.

`dam channel slack-dm` is the DM Bridge: `status` reports whether the user's Slack account can be paired, `connect` binds the agent to the user's own direct message with the bot, and `disconnect` releases it.
It works only where the deployment trusts the Slack workspace for email pairing and the user's email is verified there; `status` says why when it cannot.

### Skills on DAM agents

These manage the skills a DAM agent carries, not the skills you have.

```sh
dam skill source list --agent my-agent
dam skill catalog <source> --agent my-agent
dam skill install my-agent --source <source> --name <skill>
dam skill uninstall my-agent --source <source> --name <skill>
dam skill list my-agent
dam skill publish my-agent --name <skill> --source <source>
```

`catalog` with `--agent` marks each skill installed, not installed or with an update, and reads a private source through that agent.
`install` takes the source's latest commit; run it again to update a skill.
`publish` opens a pull request that adds a standalone skill, one `dam skill list` shows under Standalone, to a GitHub source.
When you are a DAM agent, you manage your own skills: name yourself with `"$PLATFORM_AGENT_ID"`.
A skill you install lands on your disk and your harness reads it from your next session.
To publish one you wrote, put its directory with its `SKILL.md` in your skill path first.

### Spend

In the web app, **Home**'s **API spend** card shows the last months, and **Usage details** opens Settings › Usage for any dates they pick.

```sh
dam spend status my-agent
dam spend daily --days 30
dam spend limit set my-agent --usd 10
dam metrics my-agent
dam telemetry show my-agent --session <session-id>
dam telemetry export my-agent --signal logs --since 24
```

`dam metrics` splits an agent's spend by model, by sub-agent and by session, and lists its latest calls with what each cost.
`dam telemetry export` writes an agent's records, or with `--signal spans` its trace spans, as JSON lines, oldest first.
When you are a DAM agent, read your own spend, limits, records and spans this way: name yourself with `"$PLATFORM_AGENT_ID"`.

### Satellites

`dam satellite` (experimental) lets a DAM agent call tools on this machine, and keeps running while it serves them.
It exposes the user's machine, so start one only when the user asks for it.

## In the web app

When the user asks where in the web app to do something, answer with the page rather than a command, and name pages only as they are named here.

- **Home**: their agents, the approvals waiting on them, **API spend** — **Today**, **This month**, which is the calendar month, and **Last month**, whose **Usage details** opens Settings › Usage — and the compute card showing the memory, storage and CPU their agents share, with each agent's share.
  The bell in the chat's top strip holds the outage alerts when a model provider fails their unattended work, and a banner across the top says when a provider is having problems.
- **Artifacts** — what their agents made for them — and **Starter kits**, what an agent is created from.
- **Settings › Connections**: the credentials their agents work with, such as a GitHub sign-in, a token or an MCP server.
  **Settings › Providers**: the LLM providers they connected and the default for new agents.
  **Settings › Profiles**: a named harness, model and provider that several agents share.
  **Settings › API keys**: the keys the user's tools use to act as them.
  **Settings › Usage**: spend over the dates they pick.
  **Settings › Schedules**: every schedule they have.
- **Configure agent**, from an agent's row in the sidebar or in Home's list: **General**, which holds its name, avatar and description and the harness and model its sessions start on, then **People**, **Providers**, **Connections**, **Network access**, **Environment vars**, **Channels**, **Chat forms**, **Skills**, **Schedules**, **Usage**, and **Apps** where the install has them.

For anything the map doesn't cover, say you don't know the way there, and offer a command only when this page or `dam <command> --help` shows one: never name a screen of your own.
When you can't do something where the user is — in Slack, in a channel, in a chat — say so in one line and link the page here where it is done, rather than naming a screen or telling them to find it.
Slack carries the addresses; if you have none, name the page and stop.
A secret is no exception: a connection's credential is entered on Settings › Connections, and an API key is made on Settings › API keys, so link that page and never ask for the secret.

## Exit codes

| Code | Meaning                                                                 |
| ---- | ----------------------------------------------------------------------- |
| 0    | Success                                                                 |
| 1    | Failure; the message on stderr says why                                 |
| 2    | Invalid input, including a missing flag the CLI would have prompted for |
| 3    | This CLI is older than the server accepts; update it                    |
| 4    | `dam auth status` found no valid sign-in                                |
| 5    | The agent ref matched no agent, or more than one                        |
| 6    | No network rule with that id                                            |
| 7    | The agent could not be woken; stderr gives the reason                   |
| 8    | The approval can't be answered any more: already resolved or expired    |
| 9    | No schedule with that id                                                |
| 10   | `dam terms status`: the current Terms of Use are not accepted           |
| 11   | `dam run`: the turn ended some other way than finishing, e.g. cancelled |
| 12   | `dam run`: not finished within `--timeout`; it keeps running            |
| 13   | `dam app`: the agent has no App of that name                            |
| 130  | Interrupted                                                             |

## When the CLI can't do it

The CLI is meant to do everything the web app does, so a task it can't do is a gap in the CLI.
Don't work around it through the API (hard rule 6).
Tell the user which command or flag is missing, so the gap can be closed, and point them to the web app to do it for now.
If the CLI may just be old, update it first and check `dam <command> --help` again.

## Diagnosing an agent

When the user asks why one of their agents failed, stopped answering, got slower or costs so much, read [diagnosing one of the user's agents](references/diagnose-an-agent.md) before you answer.
It reads what the platform measured first; it opens the agent's own transcripts only when that does not explain it, and it says what it could not see.
It holds for any agent that acts as the user on this install, not only the personal assistant; an agent that acts as itself cannot do it.

## Reporting a platform problem

When the cause is the platform's and no outage alert or provider status explains it, and the user asks you to report it, write a short draft meant to be public and give them a link that opens the platform's new-issue form filled in; they review and submit it themselves.
You post nothing and open nothing.
The repository comes from the `BUILD` file in the agent's image, or the upstream repository when that file is not there, never from the install's brand.
[Drafting the report](references/diagnose-an-agent.md#8-reporting-a-platform-problem) holds the rules: what never goes in the URL, the length, and the plain new-issue page for Slack and Telegram.
That is the one exception to the `platform-docs` rule against putting the user's question in a URL; the rule otherwise stands.
