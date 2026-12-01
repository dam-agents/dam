# Web search control

Last verified: 2026-12-01

## Overview

A model provider can run a web search for the model inside a model call: the IBM LiteLLM proxy runs it through its own search provider, and Anthropic runs it at Anthropic.
Such a search leaves from the provider's network, not the agent's gateway, so egress rules never see it, and the query the model writes leaves with it.
Web search control puts each such search under the owner's approval.
It is an Agent setting, off by default; an owner turns it on for an agent with a sensitive workload.
With it off, nothing changes: the gateway reads no body and search works as the provider runs it.

The control sits in the agent's gateway and the ext_authz gate ([security-and-credentials](security-and-credentials.md#hitl-ext_authz)), which the agent cannot change.
It covers a Messages API call that declares a native web search tool, on every provider that serves the Messages API (IBM LiteLLM, an Anthropic key, the Claude subscription), from any harness.
A search the provider runs inside its reply to a normal model call, as Codex's hosted search and search through Chat Completions do, cannot wait: no request of its own reaches the gateway before it runs.
The control refuses a model call that asks for one ([provider search that cannot wait](#provider-search-that-cannot-wait)).

An install can own a search key ([configuration](../configuration.md#web-search)).
An agent with the setting on then searches through the platform's own search tool, which the api-server runs, on every harness ([platform search](#platform-search)).
The same rule and the same approval decide about it, and no search of a harness or of a provider runs beside it.
The setting's text says which of the two an install has, and which harnesses it covers.

## The gateway

With the setting on, every model-provider chain of the agent's gateway ([credential-gateway](credential-gateway.md#envoy-credential-injection)) sends each request's whole body with its ext_authz check, up to 32 MiB, the Messages API's own request limit.
The gateway refuses a longer body with a 413 instead of sending part of it: a check that read part of a body could be padded past, with the search tool after the part it read.
Other chains read no body for this control.
The gate reads every request such a chain sends, also one whose path the spend meter does not count, since the meter's mark of the chain, not of the path, says it is a model call.

The gateway and the approval check both read the setting from the Agent's definition, so they agree in every agent store.
The setting is part of the gateway's revision, so turning it on or off restarts that agent's gateway, a few seconds without egress, and the UI warns first, as it does for a rule that changes what the gateway inspects.
On an owner gateway, only that agent's listener changes.
A model call that has a body but reaches the gate without it comes from a gateway still restarting onto the setting, and is refused with a retryable answer rather than passed.
A sub-agent or an Environment that an agent with the setting creates has a gateway of its own, so it is created with the setting on.

## Reading a model call

The gate reads the body as one strict JSON document in UTF-8: a body that is not one, that repeats a key in any object, or that a lenient parser would read and a strict one would not, is unreadable, since a provider might read in it a tool the gate did not.
An unreadable body on an endpoint of the Messages, Responses or Chat Completions API is refused; on another endpoint, such as a file upload, it passes.
A call is a search when any tools list in it, at any depth, holds a native web search tool, the server tool whose type is web search and a date; a message batch therefore counts, and token counting, which runs no tool, does not.
The gate reads the path as a provider routes it, decoded and folded, so a path spelled differently still names the Messages endpoint.

The approval shows the query when the call has Claude Code's shape: Claude Code runs each search as a separate request that declares only the search tool and names the query in its one prompt.
Any other search leaves the query to the model, and the approval says so.

## Provider search that cannot wait

The Responses API's hosted search and the Chat Completions search options ask the provider to search inside its reply, with a query the model writes there.
A call asks for one when the tools list of its top object holds a tool whose type starts with `web_search` and is no dated Messages tool, or when its top object sets `web_search_options`.
Only the top of the body counts, since both APIs read them there: the same words inside a conversation's history ask the provider for nothing.
The gate refuses such a call whole, with a 400 that a harness does not retry and a text that says why and how to turn the built-in search off.
It refuses whatever the agent's web search rule says, because an allowed search of this kind would still run a query nobody saw, and it files no approval.
It also refuses to create a batch from an uploaded file: the batch's requests are lines of that file, which passed as an upload the gate does not read.

Codex declares the hosted tool in every model call.
So with the setting on, both of Codex's launch scripts pass `web_search="disabled"`, read from the same `PLATFORM_WEB_SEARCH_CONTROL` variable as Claude Code's hook reads, and Codex leaves the tool out.
On an install with no search key, a Codex agent then has no web search while the setting is on, and the settings card says so.
The flag is a convenience, as the hook is: an agent that starts Codex another way meets the gate's refusal on every turn.

## Platform search

On an install with a search key, the platform MCP server gives an agent with the setting on a `web_search` tool.
Either one missing, the agent has no such tool; there is no other switch.
The tool takes a query and nothing else, and returns at most eight results, each a title, a link and a short snippet.
The api-server runs the search at the search provider with the install's key, so the key never reaches an agent's machine, and only the query text of an allowed search leaves the cluster.

Calls to the platform MCP server do not pass the ext_authz gate, so the tool's handler asks for the decision itself.
It is [the hold](#the-hold)'s decision, on the same rule, with the same approval: the agent's web search rule, then the open child's refusal, then the shared decision that holds or refuses.
The Session that a scheduled run is told by comes from the platform MCP entry's session reference, written in the machine as the Model Router's stamp is; a call that names a Session the runtime cannot resolve is not run.

A tool call cannot wait as long as an approval stays open, because its request must end before the server's request timeout.
The call waits at most four minutes, with a progress notification every twenty seconds to a client that asked for one, and then answers that the search still waits and that the agent may call again with the same query.
The approval stays open for the rest of its hold window, and a call with the same query joins it.
An "Allow once" given while no call waits is used by the next call with that query, until the approval's expiry, for every owner.
A "Deny" given then refuses the next call with that query, without a new approval.
One "Allow once" runs one search: of two calls that waited on the same approval, the second is told that the search still waits, and its next call asks again.
A call that joins an approval sends no second in-session prompt.
The approval is marked as a platform search: the platform runs exactly the query shown, so its views leave out the sentence about more queries.

On such an install, the gate holds no search.
A Messages call that declares the native search tool is answered as a failed search whose text names the platform's tool, whatever the rule says, and files no approval.
The agent's machine carries `PLATFORM_WEB_SEARCH_TOOL=1`, a [built-in contribution](runtime-delivery.md), and both of Claude Code's launch scripts then start it without its built-in search tool; Codex starts without its own as it does on every install.
The security log gets the events of a held search, on the MCP surface, and never the query or a hash of it.

Each search the provider answered is one entry in the spend ledger ([spend-limits](spend-limits.md#ledger)).
A search is not a model call and comes from no access-log record, so the tool books it itself: one call with one web search, in dollars, at the install's price per search, under a Connection, a provider and a model name of its own, which the screens show as "Web search".
It counts for the payer and the owner like a model call, so it moves the day counters that limits and the ceiling read.
Nothing checks a limit before a search runs: a platform search is recorded, not limited.

## The hold

For a search, the gate reads the agent's **web search rule** first: one per agent, allow or deny, never keyed on a query, because the agent writes the query.
It is stored apart from the agent's egress rules, and neither an egress rule that allows every host nor the allowance of a provider's own hosts lets a search through.
Rules and approvals belong to the agent whose rules decide its requests, so a sub-agent's search asks its driver, as its network requests do.
An open child, whose network allows only what is listed for it, has its search refused when no rule allows it.

With no rule, the shared decision of [owner requests in Slack](slack-owner-requests.md) holds or refuses the search: a search in a run nobody attends is refused at once, a channel turn with no interactive session attached, as for network requests, or a call whose Session a schedule started.
The Session comes from the Model Router's stamp, written in the machine, so it can only turn a hold into a refusal.
A held search ends when its client goes away, and a "Don't wait" press of a Slack turn ends it when the turn ran on its Session.
The refusal leaves its approval for the owner, and its text says how to add the rule that lets such runs search.

Otherwise the search waits as a **web search approval**, where network approvals show: in every open conversation of the agent, on Home and behind the approvals bell, and as an in-session prompt to attached clients such as the CLI.
A retry of the same search joins the waiting approval: the same whole query, or the same body when the model chooses the query; a different search files its own.
The approval shows at most the first thousand characters of a long query, but two queries that differ after that are still two searches.
Allow once sends the call on to the gate's other checks, and deny refuses it.
Always allow and always deny write the agent's web search rule, also on an approval whose hold already ended; the owner changes or clears the rule under Web search in the agent's Network settings.
Only the answer that settles the approval writes the rule, so of two answers given at once the losing one changes nothing.
The rule stays when the setting turns off and answers again when it turns back on, so the Network settings show a stored rule while the setting is off too, and the warning before turning the setting on names it; the setting turns on only once the stored rule has loaded.

## The harness's own question

Claude Code asks for its own permission to use its search tool before it sends the search request, so in "Ask for approvals" the owner would be asked twice.
An agent with the setting on carries `PLATFORM_WEB_SEARCH_CONTROL=1` in its machine's env, a [built-in contribution](runtime-delivery.md), and the Claude Code image's managed settings hold a hook that allows the search tool when that variable is set.
So with the setting on, the gateway's question is the only one, in every Tool approval mode, and the settings card says so; other tools still follow Tool approval.
With the setting off the variable is absent, the hook says nothing, and Claude Code asks as before.
Turning the setting on or off pushes the agent's runtime state, and the harness restarts on the new env as for any env change.
The hook is a convenience, not the control: an agent that changes its own settings changes only who asks first, never what the gateway holds.

## What an allowed search does

An allowed Messages search still runs at the provider: the platform approves it but does not run it.
The IBM LiteLLM proxy lets the model search again with queries it writes after reading the first results, up to two more by its default, and reports only the first, so the approval says that an allowed search may run up to two more queries.
An allowed platform search runs one query, the one the approval shows.

## The refusal

A refused search is answered as a successful Messages reply whose search failed as unavailable, streamed when the call streams, with a text that says the platform refused it and why.
A refusal by the rule says where the owner changes the rule; a refusal of one search, denied or unanswered, says that web search is not turned off, so the agent does not tell its owner to turn it on.
The agent reads a failed search and keeps working; a refused model call would end its session.
Claude Code then falls back to fetching pages, which run from the machine under the agent's egress rules.
An endpoint that creates no message, such as a batch, gets a plain 403 instead.
Every refusal carries the platform's refusal header, and the spend ledger drops the refused call as it drops every call the gate refuses ([spend-limits](spend-limits.md#ledger)).

A refused platform search is a failed tool call with the same reason in its text.
A search that still waits is a normal tool result, so a harness does not count the wait as a failure.
A failure of the search provider is a failed tool call in the platform's own words, without the provider's text.

## Limits

- The IBM LiteLLM proxy ignores the domains a search asks to be limited to, and reports no searches in its usage, so the spend meter counts none.
- A provider search the gate cannot tell from the body passes unseen: a model that always searches, such as a search-preview model, a provider's own search tool under another name, or a stored prompt that carries the tool.
- A harness other than Codex that declares a provider search is not reconfigured: its model calls are refused until its search is turned off in the harness.
- A Codex process started another way than through the platform's two launch scripts, such as `codex exec` from a shell, declares the search and is refused, unless it is given `-c web_search="disabled"`.
- An agent whose image is older than this control's Codex flag keeps declaring the search, so its Codex turns are refused until the agent moves to the new image.
- An agent whose image is older than Claude Code's launch flag keeps its built-in search on an install with a search key; each such search fails with a text that names the platform's tool.
- A Claude Code process started another way than through the platform's two launch scripts keeps the built-in search in the same way.
- The search key has no quota: a platform search is written to spend, and no spend limit stops one.
- A provider failure after an "Allow once" has used that answer up, so the next call asks the owner again.
- While the owner has not answered, the agent's calls come and go, so a Slack card says in turn that the agent waits and that it went on without the search.
- An agent whose platform MCP server is missing from a session has no search in it: the built-in one is off and the gate refuses it.
- A harness that is not Claude Code or Codex gets the platform's tool like any platform tool; whether it also has a search of its own depends on the harness.
- It covers the model calls of the agent's model-provider Connections; a model API the agent reaches with a key of its own, through an egress rule, is governed by that rule alone.
- Reading every body costs the agent's model calls a buffer and a parse in the api-server, which is why the setting is off by default.
