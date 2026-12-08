# Web search query check

Last verified: 2026-12-08

An agent writes each web search query itself, so a query can carry data the agent has read.
The **query check** looks at a query before the search leaves the cluster.
A query that looks like it holds personal data or a secret is a **flagged query**.
Its search waits for the owner, whatever the agent's web search rule says.
The check is part of [web search control](web-search-control.md) and runs only for an agent with that setting on.

## How it works

### What is checked

The api-server checks every search whose query it sees.
That is every platform search, and a held Messages search when the call shows its query.
The check runs inside the api-server, so no query leaves the cluster to be checked.
A query that could not be checked is refused, never run unchecked.
So is a query longer than 4,000 characters, which the check does not read.

### What it finds

The check knows shapes, not meaning.
It finds an email address, a phone number, and a payment card or bank account number that passes its checksum.
It finds a provider key with a known prefix, a token and a private key.
It finds a value with a letter and a digit that is assigned to a name such as `password` or `API_TOKEN`.
It does not flag text only because it looks random, so a commit id or a hash passes.

The check is one inspector behind a port.
A classifier can take its place or join it, with no change to what follows.

### What a flagged query does

A deny rule still refuses the search.
An allow rule does not answer a flagged query: the search waits as a web search approval.
An approve once given earlier for the same query still lets it through once.

The approval names the kinds found, and the web UI marks the found text in the query.
Slack is outside the cluster, so a Slack card names the kinds and shows the query with each found text replaced by its kind.
The approval takes **Allow once** and **Deny**, and the server refuses the two rule answers for it.
So one answer never decides a later search.

A run nobody attends cannot ask its owner, and neither can a sub-agent in open mode.
Their flagged search is refused at once.
The refusal names the kinds found, and tells the agent to search again without that data.
A refused run leaves its approval for the owner to see, as any refused search does.

The security log records that a search was flagged and with which kinds.
It never holds the query or the found text.

## Guarantees

- A flagged query reaches the search provider only after its owner allowed that one search.
- The found text of a flagged query is not sent to Slack.
- No answer to a flagged search writes the agent's web search rule.
- A query is checked inside the api-server, and an unchecked query does not leave.
- Nothing turns the check off for an agent with web search control on.

## Limits

- The check misses what has no known shape: a name, a customer, a project, a secret with no prefix, a password of letters only.
- It can flag text that only looks like data, which costs the owner an approval and an unattended run its search.
- A Messages search whose query the model writes at the provider is not checked.
  The further queries an allowed Messages search may run are not checked either.

## Related

- [web-search-control](web-search-control.md): the setting, the rule, the hold and platform search.
- [slack-owner-requests](slack-owner-requests.md): when a request is held or refused, and its card.
- [logging](logging.md): the security log.
