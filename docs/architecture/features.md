# Features

Last verified: 2026-12-15

A **feature** is a per-user switch for a pre-release surface.
It lets a person try a surface before it is part of the product.
Every feature has a **level**: experimental or internal.
A feature flag decides what a person sees, never what they may do.

## How it works

### Levels

An **experimental feature** is one any person may try.
The test is whether it is fine for a normal user to turn it on today.
Its switch is under Settings › Experimental features, a tab that hides while it has no switch to offer.
The experimental features today are [Apps](apps.md) and [owner requests in Slack](slack-owner-requests.md).

An **internal feature** is one the team is still trying out, and most will not stay as they are.
Its switch is on the Internal features page, which no navigation lists: only its address opens it.
The page is hidden, not locked, so whoever knows the address may switch an internal feature on for themselves, on any install.
The page also carries the button that resets the user's [onboarding progress](getting-started.md#starting-over).

The internal features today:

- advanced connection types;
- the processes panel ([agent-processes](agent-processes.md));
- the Hermes harness;
- GitHub Enterprise hosts ([github-connections](github-connections.md));
- network approvals in the chat ([security-and-credentials](security-and-credentials.md));
- one-time tasks in the schedule form ([schedules](schedules.md));
- the assistant's security check ([assistant](assistant.md#the-security-check));
- the left nav tree, one group of pinned and recent Sessions for each Agent ([sidebar](sidebar.md#the-tree));
- Restricted Agents, offered when a person creates an Agent ([restricted-agents](restricted-agents.md));
- sealed artifacts, which shows the person's artifacts as Sealed Pages ([sealed-pages](sealed-pages.md));
- Sentry, on an install that has it ([company-security-policy](company-security-policy.md)).

The Sentry feature offers an Agent's Sentry switch, its agent policy and the Operator's company security policy card.
An Agent that has Sentry on keeps its switch and its policy for everyone who opens its settings, so its owner can always turn it off.
The feature never decides whether Sentry's rules apply: the Agent's switch does.

### Life of a feature

Every feature has a **tracking issue** and a **since** release, set in the contract beside its level.
The issue names the owner, why the feature exists, what the team wants to learn, and in time the decision.
It carries the label of the feature's level, `feature:internal` or `feature:experimental`, so the open issues with either label list every feature and its reason.

Every feature defaults off.
A feature moves from internal to experimental by changing its level, and each user's stored choice stays.
Graduating a feature to always-on is deletion: its id and its gates go, and stored choices for it are no longer read.

### What the install decides

An operator can take an experimental feature out of users' hands with the chart's `features` value.
It gives each feature a mode: `user` leaves the per-user switch, and `on` or `off` decides for every user.
A feature `features` does not name takes the `featureDefault` mode, `user` unless set.
A pinned feature's switch is hidden, and the api-server answers the flag from the mode, so every surface sees the same answer.
Returning a feature to `user` restores each user's own choice.

The install has no say over an internal feature, which always reads as `user`.
That is what lets the team try one where real work happens.
A `features` value that names an internal feature fails the install, so an operator never trusts a pin that does nothing.

### What a flag gates

Flags are stored on the server, per user, because a pre-release surface is not only UI.
A flag may decide:

- **UI surfaces**: navigation, settings tabs, panels, and the lists a picker reads.
  Most features gate only these.
- **Agent tools**: whether the feature's tools are registered on an Agent's platform MCP server, decided per session from the owner's flags.
- **A create the platform makes for the person**, such as the Schedule that runs the assistant's security check.
- **How a request reaches the person**, such as whether an owner request goes to their Slack DM.
- **Whether a section of a shared read is computed**, so that users without the feature do not pay for its queries.
- **How an owner's artifacts are shown to everyone who opens them**, as Sealed Pages or not.
  That flag is read from the artifact's owner when the artifact is shown, never from the person who opens it.
  It limits what the page does in the browser, and refuses no call to the platform.

## Guarantees

- A flag is progressive disclosure, not authorization: it never gates an endpoint.
  A flagged-off client that calls a feature's procedure gets a valid, owner-scoped answer.
- Anything that must be denied is enforced by authentication and owner scoping, never by a flag.
- No feature is on by default: in `user` mode a person who stored nothing has every feature off.
- An internal feature is always each person's own choice, whatever the install says.
- Unknown or removed feature ids in storage are ignored, so retiring a feature needs no data migration.

## Related

- [getting-started](getting-started.md): the onboarding reset on the Internal features page.
- [slack-owner-requests](slack-owner-requests.md): the one experimental feature.
- [security-and-credentials](security-and-credentials.md): what does deny access.
