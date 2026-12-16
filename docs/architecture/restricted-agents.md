# Restricted Agents

Last verified: 2026-12-15

A **Restricted Agent** is an Agent that carries the restricted mark.
The mark stands for a constraint on where the Agent's data can go.
Today the constraint is on its network: nobody widens it, and a request to a host outside the organization waits for its owner.

## How it works

### The mark

A create may mark the new Agent as restricted, from the create menu or from a starter kit ([agent-lifecycle](agent-lifecycle.md), [starter-kits](starter-kits.md)).
A starter kit whose network access is full web access cannot make one, and its apply is refused.
The person confirms a summary of what such an Agent does before it exists.
Only the create can set the mark.
No later call sets or clears it, and an Agent that exists cannot become restricted.

A sub-agent or an App of a Restricted Agent is restricted too ([sub-agents](sub-agents.md)).
Its create takes the mark from its parent, whether the parent's Agent or its owner makes it, so every limit that reads the mark holds on it.
The mark is inherited, not chosen: no create makes such a child unrestricted, and no feature of its maker decides it.
A child made before its parent's mark passed on keeps no mark.

Everyone who can open the Agent sees the mark beside its name in its chat, in its settings and in the left nav.

### Nobody widens its network

One permission of the [access](access.md) model opens an Agent's network: it covers everything an Agent reaches without asking.
The owner holds it on an ordinary Agent.
On a Restricted Agent no role holds it, the owner included, signed in or by key.
The calls that need it are:

- an allow rule, written or changed;
- a preset other than none;
- an answer to an approval that is remembered, for a path, for a host or for every sub-agent;
- turning web search control off;
- a web search rule that allows.

A call that opens for some inputs only, such as a new rule, needs it for those inputs.
The permission for the network rules themselves stays with the owner.
So the owner adds and removes a deny rule on a Restricted Agent, and answers one approval at a time.
A rule the Agent proposes is refused, with that reason.
The constraint is read after the roles, so a caller with no right on the Agent is told that, as before.
A Restricted Agent is made with web search control on.

### What its network reaches

The egress gate ([credential gateway](credential-gateway.md)) answers a Restricted Agent's request from four things only.

- A deny rule of the Agent refuses the request.
- A rule that one of its Connections gives allows that Connection's host.
- The platform's own rule allows the Agent's Apps, until the owner removes it.
- A host inside the organization is allowed, on the default port of its scheme.

Any other host is outside: the request is refused, or waits for the owner with its content, as described below.
An allow rule in the store is never read, whichever path wrote it.
The platform's own services pass as they do for every Agent.

The install lists the hosts inside the organization in the chart, as host names and `*.parent` wildcards.
The list is never copied to an Agent: the api-server reads it at start, so a change reaches every Restricted Agent with the next rollout.
It is empty by default, so a Restricted Agent then reaches only its Connections.

An Agent is also held to this when its parent carries the mark, which covers a child made before the mark passed on.

A Restricted Agent is made with no trusted public hosts.
Its network settings show the inside hosts and offer only a deny rule.

### A person approves one outside request

A request to an outside host that the gateway decrypted and sent whole waits for the owner, like any held request.
The approval carries the method, the address, the whole body and every header the agent sent but the Session's own two.
The owner answers allow once or deny, and nothing else is offered.
The answer covers that request only: the approval is filed under a digest of all the request carries, so a request that differs in one byte waits on its own.
The content is kept only while the approval waits, and it is never logged.
When the client stops waiting, the approval closes; a request or search sent again never takes an earlier answer.
The platform's own search tool is the exception: its call asks again, so its answer is kept.
Such a request is placed on no Slack card, which shows no content: it waits in the web UI.

A body of 64 KiB or more cannot be shown whole, so the check refuses the request at once, with status 413 and the reason.
A request the gateway did not decrypt is refused the same way, and so is one sent without TLS, or with a header value that is not text.
A request that asks to change the connection's protocol, such as a WebSocket, is refused too: what follows it is no request, and no approval would cover it.

Each web search of a Restricted Agent waits for the owner with its query, since web search control is always on and a rule that allows searches is never written.

### Certificates for its gateway

The api-server holds a CA certificate under the install's gateway CA: the gateway intermediate.
cert-manager issues and renews it, and the api-server reads the renewed files without a restart.
A gateway asks the api-server for a serving certificate for one host name, on the port the egress check uses.

- It signs only for a Restricted Agent's gateway.
- It signs only for a plain DNS host name: no IP address, no wildcard, no name of the cluster's own.
- It signs for at most 500 different names per Agent.
  A gateway asks again for every name it holds, so the count clears only when the gateway restarts.

A request it refuses gets no answer.
A certificate is for that one name, for server authentication, with a key of its own, and lives two days.

### Its gateway decrypts every host

An ordinary gateway decrypts only the hosts of the Agent's Connections and passes every other host through by its server name.
A Restricted Agent's gateway has no pass-through: it terminates TLS for any host, with a certificate it fetches the first time the agent names that host.
So the egress check reads the method, address and every header line of each request, and the first 64 KiB of its body with a mark when there was more.
The check gets the TLS server name too, and refuses a request whose Host header names another host.
The gateway dials the upstream over TLS and verifies it against the install's trusted roots.

A handshake has a deadline of 15 seconds, because a certificate the api-server refuses is never answered.
A Restricted Agent always has a gateway of its own: it never joins its owner's shared gateway, so the names one agent asks for cost only that agent.

### Who is offered one

The internal `restricted-agents` [feature](features.md) decides whether the web UI offers a person a Restricted Agent.
It hides the offer and refuses nothing: a create through the API takes the mark with or without it.
The feature never decides whether an Agent is restricted: an Agent keeps its mark when its owner turns the feature off.

### Usage

A person's choice of a Restricted Agent in the create menu is recorded as the sandbox entry point with a restricted attribute ([usage-tracking](usage-tracking.md)).

## Guarantees

- Only the calls that make an Agent take the mark.
- The mark of an Agent never changes.
- No API call widens the network of a Restricted Agent, whoever makes it.
- A stored allow rule never opens a host for a Restricted Agent, unless a Connection of the Agent or the platform gives it.
- A Restricted Agent's request to a host outside the organization is sent only after its owner allowed that one request, having been shown all of it.
- The content of a held request is dropped when the approval is answered or expires.
- The api-server signs a gateway certificate only for a Restricted Agent's gateway, and never for a name of the cluster's own.
- No request of a Restricted Agent leaves its gateway undecrypted.
- A Restricted Agent is never served by its owner's shared gateway.
- The constraint never allows a call that the roles or the key's scopes deny.
- Every sub-agent and App of a Restricted Agent carries the mark.
- The web UI offers a Restricted Agent only to a person with the feature on.

## Known limits

- Software that pins a server's certificate, or ignores the sandbox's trusted roots, cannot connect through this gateway.
- A model provider's host is reached only through a Connection, since the trusted public hosts are not given.
- A Restricted Agent made before this constraint keeps stored trusted rules, no longer read.
- A sub-agent or App made before the mark passed on stays unmarked: its outside requests fail at the handshake, with no reason.

## Related

- [access](access.md): roles and permissions, which the constraint will build on.
- [grant-scopes](grant-scopes.md): the scope of a grant.
- [features](features.md): internal features.
