# Spend limits

Last verified: 2026-12-10

DAM measures what each model call costs in the agent's own gateway, for every harness and provider.
That number is **Metered Spend**: the agent cannot change it, because the meter runs only in parts the agent does not control.
Every spend figure and every limit reads it.
Owners cap it with **Spend Limits** and operators with a **Spend Ceiling**; at a limit the gateway refuses the next model call.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/spend-limits-metered-call.dark.svg">
  <img src="../diagrams/spend-limits-metered-call.light.svg" alt="A model call goes from the harness to the gateway, which asks the api-server whether it may go; under every limit the call reaches the provider and the gateway sends a spend record; at a limit the call is refused and the owner is asked whether to continue">
</picture>

## How it works

### The meter

The meter sits in the agent's paired `gateway`, on every host chain whose credential comes from a model-provider Connection.
Before a call goes out, it gives the call an id the agent cannot set and names the call's Connection and provider.
The `gateway` hands these facts to the api-server's check, so the check and the ledger see the same call.

The meter reads the provider's reply as it passes, without buffering or changing it.
It takes the token counts only from the usage objects in the structure of the reply.
For each count the highest value wins, so a repeated or forged usage object can only raise a count.
A Messages stream is the one exception: its closing usage event sets the counts, because some upstreams give the real split only there.
It then sends one spend record per call to the api-server, on the address that the `controller` gives only this agent's gateway.
The same address answers the gateway's checks, so both are tied to the agent alike.
While a long call runs, the meter also sends its counts so far, so a call that a gateway restart cuts off still leaves its partial counts.

Only model calls are metered, streamed or not.
Model lists and token counting are free; every other request on a metered chain is metered, so a limit sees a new endpoint's spend and estimates a batch's.
The session stamped on a call serves display only; no total and no limit depends on it.

### Prices

The meter counts tokens and a limit is in money, so the api-server prices each record when it arrives.
A call is priced in its provider's unit: dollars, list-price dollars for the Claude subscription, Bobcoins for Bob, or nothing for a free provider.
The price comes from the first source that has one:

- an operator price from the chart (`apiServer.spend.priceOverrides`), set only to correct a price;
- a provider rule, such as a free provider or Bob's own Bobcoins in each reply;
- the provider's price list: IBM LiteLLM's own prices, which the api-server reads from the proxy, or Anthropic's list prices from a pinned copy of LiteLLM's public price list;
- for IBM LiteLLM, the cost that LiteLLM put in its reply.

Price refreshes from a proxy follow the outbound address and redirect rules on [Connections](connections.md#guarantees).

A call that no source prices waits for its price ([Estimates](#estimates)).
No call takes a price from a similar model.
OpenAI and Bedrock have no public prices in DAM yet, so without an operator price a spend limit does not stop them.
A call that had a real price keeps it.

### The ledger

A call counts for its payer and the payer's owner, on the UTC day the call started.
The api-server decides the payer: the agent itself, its parent for a [sub-agent](sub-agents.md), or its root driver for an Invocation target.
A sub-agent's call counts for the sub-agent too.
Postgres keeps a daily rollup and a row per call, and both outlive the agent.
No limit reads the call rows; they serve the cost of each turn and call.
Redis keeps the day's totals per agent, owner and Connection for the check.

Each record carries the call's counts so far, and the api-server adds only the difference, so a call counts once.
A [platform web search](web-search-control.md#platform-search) is booked here too, at the install's price per search; it moves the day's totals but no limit stops it.

### Estimates

A call whose usage or price is missing or unsure is marked estimated, and an estimate counts high.
A successful reply without usage, or a call whose record never arrives, counts as the payer's most expensive recent call on that Connection.
A real record that arrives later corrects the estimate.
Two estimates count nothing: a call that got no answer, which the provider does not bill, and a call waiting for its price.

### Limits and the ceiling

The owner sets four kinds of daily limit, each counting the current UTC day:

- **Agent limit**: dollars for one agent, its sub-agents included; a sub-agent's own counts its own calls.
- **Own limit**: dollars for all the owner's agents together.
- **Connection limit**: one agent's calls on one of its Connections, in that Connection's unit.
- **Connection limit for all agents**: all the owner's agents on one of the owner's Connections, in its unit.

The dollar limits and the ceiling count only metered dollar spend on paid providers.
So the Claude subscription and Bob are limited only by their Connection limits.
The owner sets, removes and continues a limit, from an unrestricted login.
An agent sets and removes a limit only on its own sub-agent ([granting](granting.md#a-spend-limit)), and never continues one.

The **Spend Ceiling** is the operator's hard daily dollar maximum for one user, over all the user's agents.
A platform operator sets it per user with `dam spend ceiling` or in the Operator tab of Settings.
A user without one gets the chart default, `apiServer.spend.defaultUserCeilingUsd`, which is off at first.
A user cannot change their ceiling, but can set an own limit below it.

On each metered call, the check reads every limit that counts the call, today's extensions and today's spend.
Any reached limit refuses the call.
A call that already streams continues to its end, so spend can pass a limit by the calls that were running.

### Refusal and continue

A **Refusal** is shaped for the call's API path, never for the harness, so each harness stops at once instead of retrying.
It says the day's quota is spent and what to do next.
Every refusal carries a header that marks it as the platform's, so the Model Router passes it to the harness unchanged.
Unmetered paths are never refused.

A limit is soft.
At a refusal, the api-server asks the owner on Home with a spend-limit approval, one per reached limit.
The question about a limit on one agent names that agent.
"Continue" adds one **Extension** for that day, which raises the effective limit by one more limit amount.
A question cannot be denied: the limit stays reached until the owner continues it, changes it, or the day ends.
A limit for all agents asks once, and a continue lets every agent go on.

The ceiling is hard: its refusal asks nothing, because "continue" cannot lift it.
When the ceiling and a soft limit are both reached, the ceiling's refusal applies.

### Unattended work

At a limit or the ceiling, work that nobody watches does not start, because its model calls would only be refused.
The api-server checks the work's payer before the work starts:

- a recurring schedule fire is held, and its next occurrence runs as usual;
- a one-time fire waits until the next UTC midnight, or until the owner sets or continues a limit;
- a sub-agent spawn is refused before anything is created;
- a channel turn does not start, and whoever waits is told why and when the agent answers again;
- a viewer's prompt on a shared interactive page does not wake the agent.

The owner gets one message per limit level, in Slack or else Telegram, with a link to the limit.

### Screens

The owner sets each limit in the agent's settings, or in Settings for the limits over all agents.
The api-server works out which limit stops an agent first, so the screens, `dam spend status` and the agent's own tool agree.
An agent reads its own limits and spend through a platform tool, a sub-agent its parent's limits too.
It has no tool to set, clear or continue a limit.

## Guarantees

- Metered Spend is measured in the `gateway` and priced in the api-server; the agent can change neither.
- A spend record is tied to its agent by an address only that agent's gateway reaches.
- A sub-agent's calls count against every limit of its parent, whatever limit the sub-agent has.
- Only the owner continues a limit, or changes one that counts an agent's own calls.
- An agent sets a limit only on its own sub-agent, never above its own of the same kind.
- Only a platform operator sets a Spend Ceiling, and "continue" never lifts it.
- When the user's ceiling cannot be read, the check refuses the call.
- A call that had a real price keeps it, so a later price change never rewrites history.
- Spend outlives the agent, so deleting an agent never shrinks its owner's spend.

## Related

- [credential-gateway](credential-gateway.md): the gateway that carries the meter and the check.
- [metrics](metrics.md): per-call telemetry, the Session directory and an agent's own cost read.
- [provider-status](provider-status.md): outages, counted from the same spend records.
- [invocations](invocations.md): sub-agents and their root driver.
- [schedules](schedules.md) and [channels](channels.md): unattended work a limit holds.
- [budgets](budgets.md): the compute pool, which bounds memory and CPU rather than spend.
