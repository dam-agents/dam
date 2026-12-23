# Web search control

Last verified: 2026-12-23

A model provider can run a web search for the model inside a model call.
That search leaves from the provider's network, so the agent's egress rules never see it or the query the model wrote.
**Web search control** puts each such search under the owner's approval.
It is an Agent setting, off by default, for an agent with a sensitive workload.
On an install with a search key, the platform runs an approved search itself instead ([platform search](#platform-search)).

## How it works

The control sits in the agent's `gateway` and the api-server's approval gate ([security-and-credentials](security-and-credentials.md)), which the agent cannot change.
With the setting off, nothing changes: the gateway reads no body, and search works as the provider runs it.

### The gateway sends the body

With the setting on, the gateway sends the whole body of every model-provider request with its approval check.
Other requests send no body for this control.
A body too long to send whole is refused, since a check that read only part of it could be padded past.

The gateway and the gate both read the setting from the Agent's definition, so they agree.
Turning it on or off restarts that agent's gateway, a few seconds without egress, and the UI warns first.
A [sub-agent](sub-agents.md), an [App](apps.md) included, starts with its parent's setting, and turning a parent's on turns its sub-agents' on.
It stays on while the parent's is, and after that turns off.
An hourly sweep corrects a sub-agent the switch missed.
The gate reads the parent's too and refuses a call sent without its body.
A [Restricted Agent](restricted-agent-models.md) has the setting on from its create, and it cannot be turned off, since the egress check reads the agent's model calls from these bodies.

### The gate reads the call

The gate reads the body as one strict JSON document.
A body that a lenient parser would read differently is unreadable, since a provider might find a tool in it that the gate did not.
An unreadable body on a model API endpoint is refused.

A call is a **search** when any tools list in it declares the Messages API's native web search tool.
This covers every provider that serves the Messages API, from any harness.
The approval shows the query when the call has Claude Code's shape, where each search is a request of its own with the query as its one prompt.
Otherwise the approval says the model chooses the query.

### Provider search that cannot wait

Some APIs ask the provider to search inside its reply, with a query the model writes there, such as Codex's hosted search and search through Chat Completions.
No request of its own reaches the gateway before such a search runs, so it cannot be held.
The gate refuses a model call that asks for one, whatever the agent's rule says, and files no approval.
The refusal says why and how to turn the built-in search off.

Codex declares its hosted search in every model call.
So with the setting on, the platform starts Codex with its web search turned off.
On an install with no search key, a Codex agent then has no web search, and the settings card says so.

### The hold

For a search, the gate first reads the agent's **web search rule**: one per agent, allow or deny, never keyed on a query, because the agent writes the query.
An allow rule does not answer a query that looks sensitive: the [query check](web-search-query-check.md) holds it for the owner.
The rule is stored apart from the agent's egress rules, so no egress rule lets a search through.
A sub-agent's search, an App's included, has its own rule and approval, named after it.
Its parent's deny refuses it too; where the parent has no rule, the owner answers for both.

With no rule, a search in a run nobody attends is refused at once, following [owner requests in Slack](slack-owner-requests.md).
The refusal leaves its approval for the owner, and says how to add a rule that lets such runs search.
Otherwise the search waits as a **web search approval**, where network approvals show: in the agent's open conversations, on Home and behind the bell, in Notifications.
A retry of the same search joins the waiting approval.
A search that names a Connection the Agent no longer holds a grant of is refused, because an approve once answers only a request that still holds its Connection.

The owner answers:

- **Allow once** sends the call on to the gate's other checks.
- **Deny** refuses it.
- **Always allow** and **always deny** write the agent's web search rule, which the owner changes under Web search in the agent's Network settings.

The rule stays when the setting turns off, and applies again when it turns back on.

### Platform search

An install may hold one key of a search provider ([configuration](../configuration.md#web-search)).
It sits in the api-server's credentials Secret; no machine and no gateway holds it.
With a key, an agent with the setting on gets the platform MCP server's `web_search` tool, on every harness.
The tool takes a query and returns a few results: a title, a link and a snippet each.

The tool asks [the hold](#the-hold)'s question itself, on the same rule and the same approval, because platform MCP calls do not pass the gate.
The api-server then runs exactly the query the approval shows, and only that query text leaves the cluster.
A call cannot wait as long as an approval, so after a few minutes it answers that the search still waits.
Calling again with the same query joins the approval.
One "Allow once" runs one search.

On such an install no other search runs beside it.
The gate answers a Messages call that declares the native search tool as a failed search that names the platform's tool, and files no approval.
The platform starts Claude Code without its built-in search tool, as it starts Codex without its own.
Each search the provider answered is booked in the [spend ledger](spend-limits.md#the-ledger) as "Web search", and no limit stops one.

### The harness's own question

Claude Code asks its own permission to use its search tool, so the owner could be asked twice.
With the setting on, Claude Code's managed settings allow its search tool, so the gateway's question is the only one.
Other tools still follow [tool approval](tool-approval.md).
This is a convenience, not the control: an agent changing its own settings changes only who asks first.

### What an allowed or refused search does

An allowed Messages search still runs at the provider: the platform approves it but does not run it.
An allowed platform search runs the one query the approval shows, and a refused one is a failed tool call that says why.
The IBM LiteLLM proxy may search again with queries the model writes after the first results, so the approval says an allowed search may run more queries.

A refused search is answered as a successful reply whose search failed, with a text that says the platform refused it and why.
The agent reads the failed search and keeps working; a refused model call would end its session.
Claude Code then falls back to fetching pages, which leave from the machine under the agent's egress rules.
The spend ledger drops a refused call ([spend-limits](spend-limits.md)).

## Guarantees

- The control lives in the gateway and the gate, which the agent cannot change.
- With the setting on, no model call that declares the native web search tool reaches a provider without an approval or a stored rule.
- A web search rule is never keyed on a query, and no egress rule allows a search.
- The install's search key never reaches an agent's machine or a gateway, and only the query of an allowed search leaves the cluster.
- A provider search that cannot be held is refused, even when the rule allows search.
- Only the answer that settles an approval writes the rule.
- No sub-agent's search runs unasked unless its parent's rule allows it too.

## Limits

- The IBM LiteLLM proxy ignores the domains a search asks to be limited to, and reports no searches in its usage.
- A search the gate cannot tell from the body passes unseen, such as a model that always searches or a stored prompt that carries the tool.
- A harness other than Codex that declares a provider search is not reconfigured: its model calls are refused until its search is turned off.
- The control covers the agent's model-provider Connections.
  A model API the agent reaches with a key of its own is governed by its egress rule alone.
- Reading every body costs each model call a buffer and a parse, so the setting is off by default.
- A Claude Code from an older image, or started outside the platform's launch scripts, keeps its built-in search.
  Each such search fails with a text that names the platform's tool.
- A platform search is recorded as spend, not limited: the search key has no quota.

## Related

- [web-search-query-check](web-search-query-check.md): the check of a query for personal data and secrets.
- [credential-gateway](credential-gateway.md): the gateway's model-provider chains.
- [security-and-credentials](security-and-credentials.md): the approval gate.
- [slack-owner-requests](slack-owner-requests.md): when a request is held or refused.
- [tool-approval](tool-approval.md): how a harness asks before a tool call.
- [spend-limits](spend-limits.md): the ledger that drops refused calls.
