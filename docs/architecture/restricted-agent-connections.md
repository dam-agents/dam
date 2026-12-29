# Restricted Agent connections

Last verified: 2026-12-23

A [Restricted Agent](restricted-agents.md) holds only the Connections the install's operators allow for Restricted Agents.
Such a Connection opens only the hosts the operators name for it.
A custom MCP server is held only inside the organization, and every write through a tool waits for the owner.
This page is for anyone who changes the grants, the egress gate or the tool access of such an Agent.

## How it works

### What a Restricted Agent may hold

A grant is checked when it is written, for every principal, as a grant's scope is ([grant-scopes](grant-scopes.md)).
A Restricted Agent holds a Connection only when one of these is true:

- It is the platform's own Connection.
- It is a model provider that serves an In-house Model ([restricted-agent-models](restricted-agent-models.md)).
- It is a custom MCP server, of either kind, and every host it names, its server's included, is inside the organization ([restricted-agent-network](restricted-agent-network.md#what-its-network-reaches)).
- An entry of the operators' list names its Template and one of the hosts it names.

Any other grant is refused, and the refusal names the Connection and why.
A create that would give a new restricted Agent such a Connection, a sub-agent's included, is refused the same way.

### The operators' list

The chart lists the allowed Connections in `apiServer.restrictedConnections`.
An entry names a Template and the hosts its Connections may open, as host names or `*.parent` wildcards.
A bare `*` is refused, and so is an entry with no hosts.
The list is empty by default, so a Restricted Agent then holds only the Connections every install allows it.
The api-server reads the list when it starts and refuses to start on a list it cannot read.
A change reaches every Restricted Agent with the next rollout of the api-server.

### The hosts a Connection opens

On a Restricted Agent a Connection's network rule allows only a host the Connection opens there:

- the platform's Connection and an in-house provider open all their hosts;
- a Connection the list allows opens the hosts its Template's entries name, and no other;
- a custom MCP server opens no host: the agent reaches it as any host inside the organization.

Any other host of a held Connection is handled as any host is: inside the organization it is reached, and outside it waits for the owner.
A Connection's rule that opens nothing is kept, and never read for this Agent.
The egress gate reads the Agent's Connections only when such a rule would allow the request.

The gateway's chain for a Connection's host hands the egress check the whole request, as the chain for any other host does.
So a request there can wait for the owner with all it carries.

### Every write through a tool asks

The egress check holds a Restricted Agent's MCP tool calls to its tool access ([connections](connections.md#tool-access)).
A tool that is not a read tool asks where its rule would allow it, whatever the grant stores or the Connection's tool mode says.
An [argument rule](tool-argument-rules.md) that would allow some calls of such a tool asks too.
Nobody sets such a tool to allow: the call that stores a grant's tool access refuses it, and the tool access dialog offers only ask and block for it.
A grant's tool access is answered as enforced, so its rows and summaries show that a write asks, also when the stored access or the tool mode says allow.
A read tool keeps its rule, and so does a block.

The read tools come from the Template's own list, else from the tool list the api-server read from the server.
A custom MCP server with no Secret has no tool list, so every one of its tools asks, the reads included.
Its tool calls are checked anyway, since a Restricted Agent's gateway reads every request.

### What the owner is offered

The web UI offers a Restricted Agent only what it may hold.
Its connection catalog shows the Templates it may hold a Connection of, and only the owner's Connections it may hold.
A Connection made or changed after the catalog read what is offered stays hidden until it reads again.
A Connection of an offered Template can still be refused when it is granted, for its host.
Its connections settings say that it is offered only the Connections the organization allows, and that every write through a tool asks.

## Guarantees

- A Restricted Agent is granted no Connection that this page does not allow, by any principal.
  A held Connection that is edited afterwards is not checked again as a grant.
  The gate reads the verdict on each request, so it opens no host this page does not name.
- A Connection opens on a Restricted Agent only the hosts this page names for it.
- A write through an MCP tool of a Restricted Agent leaves only after its owner allowed that one call.

## Known limits

- A write through a Connection that is not a tool call, such as a REST call to an allowed host, is decided by the network rules alone.
- The tool calls of a custom MCP server with no Secret cannot be set to block one by one, since its tools are not listed.
- A tool call to a host outside the organization waits twice: once as a tool call, once as an outside request.
- A tool's read hint comes from its server or its Template; a server that marks a write as a read lets it through.

## Related

- [restricted-agents](restricted-agents.md): the mark, and what else it constrains.
- [restricted-agent-network](restricted-agent-network.md): the hosts inside the organization, and the outside requests that wait.
- [connections](connections.md): Connections, their Templates, and the tool access of a grant.
- [credential-gateway](credential-gateway.md): the egress gate and the gateway.
