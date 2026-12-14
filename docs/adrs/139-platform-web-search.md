---
id: 139
title: The platform runs web searches itself
status: accepted
subsystem: web-search-control
tags: [web-search, approvals, mcp, spend]
summary: An agent with web search control on searches through a platform tool that the api-server runs on an install-owned search key, so the agent's rule and its owner's approval apply on every harness.
---

# ADR-139: The platform runs web searches itself

**Date:** 2026-12-01 **Status:** Accepted **Owner:** @Tomas2D

## Context

Web search control holds a search for the owner's approval only when the search arrives at the gateway as a request of its own.
That is true of one shape: a Messages API call that declares the native search tool.
A search that a model provider runs inside its reply, as Codex's hosted search and the Chat Completions search options do, never reaches the gateway before it runs.
The gateway therefore refuses such a call, and an agent on such a harness has no web search while the control is on.

## Decision

The platform runs the web search itself: an agent with web search control on gets a search tool from the platform MCP server, and the api-server sends the query to a search provider with a key that the install owns.
The agent's web search rule and its owner's approval decide about every such search before the query leaves the cluster, on every harness.

- The tool exists only for an agent with the control on, on an install with a search key.
  There is no other switch.
- The decision is the one the gateway makes for a held search: the same rule, the same refusals for runs nobody attends, the same approval with the same four answers.
- The tool takes a query and nothing else, and returns titles, links and short snippets, never page text.
- A tool call waits a few minutes at most, then tells the agent to call again.
  The approval stays open for its full window, and an answer given while no call waits is used by the next call with the same query.
- On an install with a search key, the tool is the only way such an agent searches: the gateway refuses a native search in its favour, and the harnesses the platform starts leave their built-in search out.
- Each search the provider answered is one spend entry at the install's price per search.
  The key has no quota per user, and no spend limit stops a search.
- The security log never holds the query.

An install with no search key keeps the earlier behavior.

## Alternatives Considered

- **A tool in the agent's machine that calls the search provider through the gateway** — the owner would approve a host, not a search, and one host rule would allow every query.
- **A managed Connection to the provider's hosted MCP server, in needs-approval mode** — its verdicts count once only, so no per-agent rule; its extract and crawl tools return page text past the egress rules; and it writes no spend entry.
- **Holding the provider-run search** — impossible: no request reaches the gateway between the model's decision to search and the search.
- **A daily quota per user on the shared key** — no usage data exists yet to set one from; the spend entries give it.
- **Site limits set by the owner** — the data leaves in the query text, whatever sites the results come from.

## Consequences

- **Easier:** one approval behavior on every harness.
  Before, the control covered the Messages API only, and a Codex agent with the control on had no search.
- **Easier:** the approval shows the exact query that runs.
  A provider-run search could add up to two more queries that nobody saw.
- **Easier:** search has a cost record.
  The IBM LiteLLM proxy reports no searches in its usage, so the meter counted none.
- **Harder:** query texts of allowed searches go to one third party that the operator chose, on one key for all users.
  A provider outage or a used-up plan stops search for every agent with the control on.
- **Harder:** an agent on an image older than the launch change keeps a built-in search that now always fails, until it moves to the new image.
- **Harder:** a long wait costs the agent repeated tool calls, because a tool request must end before the server's 300 second request timeout while an approval stays open for 30 minutes.
- **Committed-to:** the search provider stays behind one port with results of title, link and snippet, so the provider can change without a change to the tool.
- **Committed-to:** the install's search key is a secret of the api-server only; no agent machine and no gateway may hold it.
