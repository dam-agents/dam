# CLI

Last verified: 2026-12-11

The `dam` CLI is the command-line client of a DAM install.
Users install it from npm on their own machine and point it at an install, and every Agent's image carries the same client for the install it runs on.
It is at parity with the web UI: every action a user can take in the browser has a command.

## How it works

### A thin client

The CLI shares the api-server's contract package, and calls the api-server over plain HTTP for most commands.
The doors that open a live conversation, such as attaching to a harness or a headless run, open a WebSocket to the api-server's relays.

The CLI owns no domain logic.
Each command group is a thin surface over the procedures its subsystem already exposes, so the concepts live on that subsystem's page.
The server is the authority: the CLI sends the request and reports the server's reason for bad input, a conflict or a refusal.

### Compatibility negotiation

Before any networked command runs, the CLI asks the api-server's unauthenticated version endpoint for the oldest CLI it accepts and the one it recommends.
The answer is one of three verdicts:

- **Ok**: the CLI is at or ahead of the recommended one, and the command runs.
- **Behind**: the CLI is older than recommended but above the floor, so it warns and runs.
- **Below the floor**: commands that need the server refuse to run, and informational ones still run.

The operator sets the floor in the chart, to drop a known-broken client.
The version and update commands also ask the npm registry for the latest CLI, so they find an old CLI even when the server cannot.

### Configuration

The CLI keeps its configuration, which names the active server, apart from its credentials.
A flag wins over an environment variable, which wins over the file, and there is no silent default.

### Authentication

`dam auth login` signs the user in to the install's Keycloak realm with the OAuth device flow.
The CLI prints a verification address, the user approves it in a browser, and it saves the credential.
Credentials are kept per host, so switching installs never overwrites one.
A lapsed access token is refreshed, and a logout revokes the refresh token, against the issuer saved at sign-in.
An authenticated call is never replayed to a moved install; an upload is refused too, and only `dam auth login` follows the move.
Logging out removes the local entry, leaving the web UI's session alone.

For CI and other headless use, a `DAM_TOKEN` bearer is used as it is and bypasses the credential store.
It may be a Keycloak access token or a Platform **API key**, and the server tells them apart.
No flag takes a token, which keeps it out of shell history and process lists.

API keys are long-lived and hold permissions; one made for an Agent acts as it.
A new key's plaintext is shown once.
A principal signed in with an API key cannot mint further keys; the server enforces that.

The CLI tells a refused request from a lost connection, and an expired session from a missing permission.

### Naming an Agent

A user names an Agent by its id or by its exact name.
The split is by shape: an id has a fixed form, and the api-server refuses an Agent name of that form, so the two never collide.
An owner's Agent names are unique, so a name matches one Agent or none.

### Command surface

The commands cover what the web UI does, in groups that each belong to a subsystem's page:

- Agents: create, update, restart, sleep, wake, disable, enable and delete, their providers and models, their name and avatar, their [sub-agents](sub-agents.md) ([agent-lifecycle](agent-lifecycle.md), [harness-config](harness-config.md)).
- [Starter kits](starter-kits.md): apply a kit and take or skip its updates.
- Sessions, telemetry and [metrics](metrics.md): an Agent's Sessions, their turns and their spend.
- Files: upload folders into an Agent's workspace, and get, put and list single files.
- [Connections](connections.md), [channels](channels.md), [skills](skills.md) and [schedules](schedules.md).
- Network rules, approvals and proposals ([security-and-credentials](security-and-credentials.md)), [spend limits](spend-limits.md), and [artifacts](artifact-library.md).
- [Chat forms](chat-forms.md), [case studies](case-studies.md) and [knowledge-base](knowledge-bases.md) shares.
- Operator tasks, such as each user's [Budget](budgets.md) and Spend Ceiling.
- The reports the [assistant](assistant.md) makes about a person's onboarding and security check.
- The [Satellite](satellites.md) worker, which turns this machine into a tool surface an Agent can call.

Command names, flags and exit codes live in the CLI's own help and code.
The CLI follows a few conventions across groups:

- Every read gives the contract's own types as JSON on request.
- Destructive commands confirm on a terminal, and refuse without one unless told to go ahead.
- Where the CLI and the UI must show or compute the same thing, both use one helper in the contract package.

### Chat from the terminal

`dam chat` is a chat Session from the user's own terminal, spoken over the Agent's chat relay as the web chat speaks it.
It starts nothing on the machine but the Agent's harness, and reaches no shell there.
A new chat is a regular chat Session, made on its first prompt, so the UI lists it with the other chats and either side can continue it.
The reply streams in, and each tool call shows as one line.
A chat form the Agent draws for the web chat shows as one line that points there, and a form's answer as one line too.
A permission request on the Session is asked at the prompt; one answered elsewhere leaves the prompt once its tool call moves on.
Ctrl+C stops a running turn, and Ctrl+C at an empty prompt or Ctrl+D leaves without stopping anything.
A permission request left open then waits for the owner, as any other does.
After a dropped connection it reconnects to the same Session, shows what the Agent did in between, and sends again a prompt the Agent never received.

### Headless runs

`dam run` is the command for CI: it opens a Session, submits one prompt, streams the answer, and exits with a code that tells how the turn ended.
The headline property is that **the caller may leave**.
Detaching never cancels a running turn.
The agent-runtime records each finished run's outcome in a **run record** on the machine's own disk, so the result can be read later.
A run that loses its connection reconnects and finishes from the record.

The CLI never answers a permission request, because an automatic deny would also deny the platform's network approvals.
It prints which approval the run waits on, and a person answers it on Home or in the approvals queue.
A request nobody answers within the runtime's wait is dropped, and the turn runs on.

### Agent skill

The `dam` skill teaches an agent on the user's own machine, in any harness that loads skills, to drive an install through the CLI.
Every install serves the skill of its own build, with an index an open skills installer reads, and an `llms.txt` that says how to install the CLI and sign in.
The CLI's tests check that every command and flag the skill names exists, so a CLI change cannot leave the skill describing a command that is gone.

The skill extends the CLI's trust boundary to the agent: **the agent never handles a credential**.
Sign-in stays the device flow a person approves in a browser.
For a new or rotated connection secret, the CLI opens the secret-entry page where the user types it, and waits for the outcome.
Approvals and accepting the Terms stay the user's decisions, which the agent relays.
A command that shares a connection or a chat with others warns who can now use what.

### Inside the platform

Every Agent image puts `dam` on the path, with no configuration of its own.
The DAM Connection ([connection-presets](connection-presets.md)) sets the server and a placeholder token for an Agent that holds it, and adds the `dam` skill.
The Agent's gateway swaps the placeholder for a real API key on the wire, the Agent's own or its owner's ([grant-scopes](grant-scopes.md#the-dam-connection)).
The WebSocket doors also send the bearer as a header, where the gateway swaps it, so they carry the same key.
The image's SSH helper asks through it for each [link ticket](sub-agents.md#entering-a-sub-agents-machine), which only the Agent's own key gets.

An agent reaches an install only through the CLI, never through the API directly.
A task the CLI cannot do is a gap in its parity with the web UI, closed in the CLI.

## Trust boundary

The CLI runs on the user's machine.
It keeps its state only in its own config and state directories, and calls only the configured server and npm.
There is no telemetry: the CLI sends nothing about the user anywhere else.

## Guarantees

- The CLI makes no call to an install other than the configured one.
- Logging out never ends the web UI's sign-in session.
- A principal signed in with an API key can never mint another key.
- The CLI never answers a run's permission request; a person does.
- An agent driving the CLI never sees a credential.

## Related

- [security-and-credentials](security-and-credentials.md): Keycloak, API keys and the Terms gate.
- [sessions](sessions.md): Sessions and the relays.
- [satellites](satellites.md): the worker the CLI runs.
- [connection-presets](connection-presets.md#platform-preset-this-install-itself): the DAM Connection.
- [credential-gateway](credential-gateway.md): how a placeholder becomes a credential.
