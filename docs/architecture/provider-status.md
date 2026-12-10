# Provider status

Last verified: 2026-12-10

When a model provider fails, a user cannot tell the outage from a fault in DAM or in their own setup.
**Provider Status** says whether each model provider answers, per Connection template: healthy, degraded, or a fault on the platform's side.
The `api-server` computes it from the calls the gateways see and from public status sources.
The screens use it to name an **Outage** where a user meets it, and **Outage Alerts** tell an owner when one fails unattended work.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/provider-status-signals.dark.svg">
  <img src="../diagrams/provider-status-signals.light.svg" alt="The gateway's call records and the public status sources feed a status job in the api-server, which writes one snapshot that the screens read and hands its state to the outage alerts, which message the owner">
</picture>

## How it works

### The gateway signal

Every model call goes through the agent's `gateway`, and its [meter](spend-limits.md#the-meter) sends a final record of each call.
The record names the call's Connection template, its payer and the status of the reply, and it is sent also when the upstream connection fails.
The `api-server` counts these records per template over the last few minutes, in Redis, so every replica writes into the same window.
It counts the calls, the failed calls, the agents with calls and the agents with failed calls.

A failed call is one whose status says the provider is down or overloaded.
A call that the gate refused, or that the harness closed before any answer, does not count.
An agent here is the payer, so the sub-agents of one root driver count as one agent.

### Detection

A template is degraded when several of its recent calls failed, at least half of them.
More than one agent must also have had failed calls, or every agent that called it.
So the broken setup of one agent does not blame a provider that other agents use without problems.

When more than one template had calls, all of them are degraded and more than one agent had failed calls, the fault is on the platform's side.
Then no provider is blamed.
The status is per template, not per model: a provider with one broken model shows as degraded when most calls use that model.

### Public sources

The gateway signal needs traffic, so a provider that nobody called recently has none.
So the job also reads public sources that need no key, for the templates that have a Connection in the install:

- the readiness check of a proxy, such as IBM LiteLLM;
- the public status pages of Anthropic and OpenAI;
- Bob's status API.

A proxy's readiness shows only that the proxy runs, not that its models answer, so it can say "unreachable" but never "healthy".
A source that does not answer, or answers in an unknown shape, gives no signal, so it never makes a provider degraded.
When the gateway and a public source both report a template, the gateway's reason wins.
A public source never makes the fault the platform's.

### The snapshot and the query

A periodic job runs in one replica, computes the state of each template with its start time, and writes one snapshot to Redis.
The snapshot expires soon after the job stops, and the status then becomes unknown.
The status query reads only the snapshot, so a request never calls a provider.
Every signed-in user reads the same status, because an outage belongs to the provider and not to a user.

### Screens

The screens read the status periodically, and at once after a turn fails:

- **The failed turn.** When a call fails because the provider is down or overloaded, the chat shows a card in its place.
  The card names the provider and the cause: no known outage, a degraded provider since a start time, or the platform's side.
  It offers Retry, Switch provider, the provider's status page and the raw error.
- **Slack and Telegram.** An addressed turn that fails for the same reason gets a reply that names the cause by the same rule ([channel-turns](channel-turns.md)).
  An ambient turn that fails posts nothing.
- **The status line.** While the open session's provider is degraded, a line above the message box says so, also before a turn fails.
- **The Providers tab.** Each provider's card in Settings › Providers reads "Outage" while its template has one.
- **The banner.** On every page but the chat, a banner names the outages of providers the user has a Connection to.
  Closing it hides those outages in that browser only, so a new outage shows it again.

`dam outage list` reads the same status and the caller's outage alerts, so an agent can diagnose another agent's failure from outside.

### Outage alerts

A schedule or an ambient turn runs an agent while nobody watches.
So an outage alert tells the owner when such work failed in an outage that lasted longer than a delay, and again when the provider works again.
The delay is the platform setting `apiServer.outageAlertDelay`.
An outage that ends sooner, or that failed no unattended work, sends nothing.

The `api-server` does not learn the outcome of a scheduled run, so a failed call of the gateway is the evidence.
The job looks up the Sessions of the failed calls in the [Session directory](metrics.md#the-session-directory) and keeps the scheduled ones.
An ambient turn that failed because the provider is down counts too.
An addressed turn does not count, because its reply already names the outage.

Each owner has one alert per template, told or recovered, and no reminders.
A told alert recovers only on evidence that the template answers again: a call that did not fail, or the public source that reported it no longer doing so.
A provider that nobody calls again keeps its alert told.
While the fault is on the platform's side, an outage seen only in failed calls sends no new message, because the provider can be innocent.

The message goes to the owner's Slack direct message, and only when that reaches nobody, to the owner's private Telegram chats.
Every owner also sees the alert as a card in the Notifications drawer ([home-feed](home-feed.md)).

## Guarantees

- Provider Status is computed from what the gateways see and from keyless public sources; a status read never calls a provider.
- Every user reads the same status.
- One agent's broken setup never marks a provider degraded.
- A public source that fails or answers oddly never makes a provider degraded.
- A public source never puts the fault on the platform's side.
- A proxy's readiness never ends an outage that failed calls showed.
- An owner gets at most one message and one recovery message per outage and template.
- An Outage Alert goes only to private chats, never to a group.

## Related

- [spend-limits](spend-limits.md): the meter whose call records feed the gateway signal.
- [metrics](metrics.md): the Session directory that tells scheduled work apart.
- [channel-turns](channel-turns.md): the reply a failed Slack or Telegram turn gets.
- [home-feed](home-feed.md): the alert card in the Notifications drawer.
- [connections](connections.md): the Connection templates the status is kept for.
