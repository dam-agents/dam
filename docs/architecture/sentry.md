# Sentry

Last verified: 2026-12-16

**Sentry** is an optional extension that fills in the platform's access rules for an Agent and checks the data its tool calls carry.
One chart value, `sentry.enabled`, installs it with the release.
It decides each Agent's tool rules from its description, turns the company security policy and each Agent's policy into rules, and answers the egress gate's data check.
It runs on sentry, the platform-free core of Sentry, and on nothing else of Sentry's.

## How it works

Sentry runs as one pod of the release, beside a small Postgres of its own.
The pod has three containers: the **onboarder**, the **data check**, and an OPA that serves the data rules on the pod's loopback.
Both of Sentry's services run on sentry's core, each from its own image: the onboarder's carries the LLM client and the rules builder, the data check's the classifier's model.

### The onboarder

The onboarder works in a loop, and learns about Agents through the api-server's internal Sentry API.
The api-server lists the Agents with Sentry on from whichever store `agentStore.authority` puts in charge, so Sentry works the same under `crd`, `postgres` and `contract`.
A list the onboarder cannot read fails the loop: it is never taken as "no Agents", so no Agent is dropped from the onboarder's state.
For each Agent with Sentry on, it reads the Agent's MCP Connections through the same API.
The onboarder holds no permission on the Agent resources; its own state is one ConfigMap of the release namespace.
It decides each tool from the Agent's description with an LLM, and writes the result as tool rules ([tool-rules-from-description](tool-rules-from-description.md)).

It splits the company security policy, and each Agent's own policy, into two kinds of rules with one LLM pass per version.
Rules about who may do what go to the api-server, which decides every call from them.
Rules about which data may go where stay Sentry's own.
The onboarder writes them to sentry's rule store in Sentry's Postgres, and publishes the policy they compose to OPA in the same step.
A write OPA does not take is not kept.
OPA keeps its policy in memory only, so once a loop the onboarder publishes the stored policy again when OPA does not serve it.

The onboarder also fills the destination catalogue that the data rules match on.
It writes one entry for each outside host the Agents' Connections call, with the type that the Connection's Template or the host's domain gives (the chart's `sentry.destinationTypes`).
A written entry is always external and untrusted, and never replaces an operator's.
Its types always hold `unknown` too, so a rule for unknown destinations still catches the host it names.

The onboarder keeps what it decided and split in a ConfigMap, so a restart decides and splits nothing again.

### The data check

Once the platform's policy allows a call of an Agent with Sentry on, or before it asks for an approval, the gate asks the data check about the call ([data-check](data-check.md)).
The data check decides in its own process, with no other service to wait for:

1. It classifies the call's arguments with the model, which finds personal data such as names, email addresses and phone numbers.
2. It builds the request as the data rules read it: the destination from the catalogue, the Agent, and the people the call is made for.
   Every person counts: a rule's exception for roles holds only when each of them holds one of its roles.
3. It asks OPA, which serves the composed policy, for the decision.
4. It maps the rules that fired to the policy sentences they came from, as OPA's answer states them.

A refusal quotes those sentences and says what the call carries, such as "personal contact details".
A refusal that no sentence states, from the rules sentry ships before the company policy's are written, is undecided, and so is any call it cannot decide.
Arguments too large to classify, or that are not well-formed Unicode, are undecided too, and never classified in part.
Too large means more than the model reads within the gate's wait with room to spare: 16,000 characters by default (`SENTRY_DATA_CHECK_MAX_CHARS`), refused before the model reads them.
The model reads one call at a time.
A call that cannot have it within 3 seconds (`SENTRY_DATA_CHECK_LOCK_WAIT_SECONDS`) is undecided, so one Agent cannot hold up the calls of every other Agent.
The data check decides by the policy OPA serves, so a write of the onboarder reaches it once published.
It reads the catalogue again every few seconds.

The gate reaches the data check only while Sentry's pod is ready.
The pod is ready once the model has loaded and a loop of the onboarder has reached the internal Sentry API.
It is not ready while it starts, restarts or is replaced in an upgrade.
It is not ready either once the onboarder could not reach that API for three loops in a row.
Meanwhile every call the gate would ask the data check about is refused with a retry, and none goes out unchecked.
Calls the data check is not asked about go on as before.

### What the chart installs

`sentry.enabled` installs the pod, Sentry's Postgres, the tokens and the Keycloak client's secret.
It wires the api-server to them: the Agent switch, the service token, the data check's address and its token.
The realm import makes Sentry's Keycloak client, whose service account reads the realm's roles that the policies name.
An install brings the Secret with the LLM the onboarder decides with (`sentry.llm.existingSecret`).
No data governance service is needed; the data check can send a span of each decision to one without waiting (`sentry.audit.url`), and is off by default.

## Guarantees

- Sentry's services reach the platform through the internal Sentry API alone, with the install's service token.
- A data rule is kept only once OPA serves the policy it composes to.
- The data check fails closed: a call it cannot decide, and a refusal no policy sentence states, are undecided, and the gate refuses them.
- While Sentry's pod is not ready, every call that needs the data check is refused with a retry.
- A refusal never names how Sentry decided: it quotes the policy and says what the call carries.
- The data check admits the api-server alone, and Sentry's Postgres admits Sentry's pod alone.
- Sentry's data rules and destination entries never reach the platform's database.

## Related

- [tool-access](tool-access.md): the tool rules, the company rules and the data check, as the platform enforces them.
- [agent-editors](agent-editors.md): who sets an Agent's description and policy, and the people a call is made for.
- [security-and-credentials](security-and-credentials.md): the install's secrets and how they reach a pod.
