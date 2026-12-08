---
id: 144
title: A search query that looks sensitive waits for the owner, whatever the rule says
status: accepted
subsystem: web-search-query-check
tags: [web-search, approvals, data-protection]
summary: The api-server checks each web search query it can see for text shaped like personal data or a secret; a flagged query is never answered by an allow rule and waits for the owner's one-time answer.
---

# ADR-144: A search query that looks sensitive waits for the owner, whatever the rule says

**Date:** 2026-12-08 **Status:** Accepted **Owner:** @Tomas2D

## Context

The agent writes each web search query itself, and the query goes to an outside search provider.
An agent that has read confidential data can put some of it in a query.
Web search control lets the owner approve a search or allow every search, but nothing looked at what a query holds.
An owner on "always allow" could not tell when a query carried data that should stay inside.

## Decision

The api-server checks every web search query it can see for text that looks like personal data or a secret, and a query it flags is never answered by the agent's allow rule: the search waits for the owner, who answers that one search.

- The check runs for an agent with web search control on, on the platform's own search and on a held provider search whose query the call shows.
- A deny rule still refuses first.
- A flagged search takes "allow once" and "deny" only; no answer to it writes a rule.
- A run nobody attends, and a sub-agent that cannot ask, get a flagged search refused at once.
- The approval names the kinds found and marks the found text.
  A Slack card names the kinds and shows the query with the found text replaced, since Slack is a third party too.
- The first check knows fixed shapes: email addresses, phone numbers, payment card and bank account numbers, provider keys, tokens, private keys, and passwords assigned by name.
  It does not flag text only because it looks random, and it knows no confidential terms.
- The check sits behind one port inside the api-server, so a classifier can replace or join the shapes.
- A query that could not be checked, or is too long to check, is refused.
- Nothing turns the check off.
- The security log records the kinds found, never the query.

## Alternatives Considered

- **Refuse a flagged search** — a shape match is often wrong or wanted, and the owner would have no way to let one through.
- **Let the allow rule win** — the owner who chose "always allow" is the one the gap hurts.
- **Check every agent's searches** — without web search control the provider runs the search and no query reaches the platform first.
- **Flag random-looking strings** — agents search for commit ids, hashes and versions all day; each false find stops a run for its owner.
- **A classifier service in version one** — none is available yet, and its delay and its own data handling are unknown.
- **A switch per agent or per install** — an owner who accepts one flagged query answers "allow once"; a switch would be one more setting to get wrong.

## Consequences

- **Easier:** an owner can keep "always allow" for an agent and still be asked before personal data or a known secret leaves in a query.
  Before, the rule sent every query out unseen.
- **Easier:** a later classifier needs no change to the decision, the approval, or the cards; it implements one port.
- **Harder:** the web search rule no longer answers every search of an agent with a rule, which the architecture stated until now.
  A scheduled run on "always allow" can now lose a search.
- **Harder:** the check misses what has no known shape, such as a name, a customer or a project.
  It is a net for accidents, not a guarantee.
- **Harder:** a false find costs the owner an approval and an unattended run a search.
  The shapes are tested against 28 everyday queries that must pass, and that list has to grow with reports.
- **Committed-to:** a query is checked inside the api-server, before anything leaves the cluster, and an unchecked query does not leave.
- **Committed-to:** a flagged search is never remembered by a rule.
