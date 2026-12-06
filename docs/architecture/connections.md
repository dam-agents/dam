# Connections

Last verified: 2026-12-10

A **Connection** is everything an agent needs to talk to one external service: a credential, the hosts to reach, config files, MCP entries and skills.
An owner makes it from a **Connection Template**, a catalog entry in code, and **grants** it to an Agent.
The grant produces **Contributions**, which the platform delivers to the agent's gateway and machine.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/connections-rails.dark.svg">
  <img src="../diagrams/connections-rails.light.svg" alt="A grant sends its egress Contributions to the egress rules that the gateway checks, and the rest over the runtime channel to the machine">
</picture>

## How it works

### Templates

A premade template, such as GitHub or Figma MCP, ships full defaults: the sign-in flow, hosts, scopes and Contributions.
A custom template ships the shape, and the user fills it in.
A template may group into a **Connection Family**, such as `github`, which the catalog shows as one page with several methods.
A [starter kit](starter-kits.md) names a family when it accepts any method of a provider.
A template may ask for config inputs at connect time, which become env Contributions.

### Connections and their credentials

Every Connection has an owner, a template, a name, its inputs, a credential and Contributions.
A Connection made in an Agent's settings is granted to it as it is made.
The credential takes one of six modes: OAuth, client credentials, GitHub App, header, SigV4 key pair, or none.
Credentials are checked by use before storage where the service allows it; minting modes and storage key pairs fail at once.
GitHub, Kubernetes and model provider tokens are tried against their service, which names the account.
A token that fails its check warns the user, who may save it.
The result and its time stay on the Connection, so a broken credential does not read as healthy.

A stored credential can be **rotated in place**.
Identity, Contributions and every grant stay, and the gateway reads the new value without a restart.
Signing in again on the same Connection renews an OAuth credential.
A permanent credential rejection marks the Connection **expired** until a new credential arrives; a retryable or unrecognized refusal backs off.
A Connection that acts as a person records **whose account** it uses.

A secret can also be typed on a **secret-entry page**.
The client receives a short-lived single-use link, and the page runs as that user.
The page shows every host the secret goes to.
An agent asks its owner for this page with `dam connection request-secret`, and gets the link and the request's state, never the secret.
Whoever may prompt the agent may ask too.
The request reaches only hosts its template presets, and grants the Connection to that agent.
An agent never starts an OAuth sign-in.

### Provider Connections

A **provider Connection** gives an agent its models.
An Agent holds at most one per **provider alias**, the name that prefixes every model the provider serves.
Each session picks its model per turn; the provider follows from its name.
A create grants the provider it names, else one the owner holds that the harness runs on ([agent-lifecycle](agent-lifecycle.md#create), [profiles](profiles.md)).

### Contributions and rails

A grant produces Contributions of these kinds:

- **env**: an environment variable; a credential is always a placeholder.
- **egress-allow**: a host the agent may reach.
- **egress-inject**: an allowed host where the gateway adds the credential, as a header or a query parameter.
- **egress-sign**: an allowed host where the gateway signs each request with the Connection's key pair.
- **file**: a config file to write in the machine.
- **mcp-entry**: an MCP server for the harness.
- **skill-ref**: a skill to install at a pinned version.

Each kind travels on one rail.
The three egress kinds become egress rules, which the gateway reads live on every request ([credential-gateway](credential-gateway.md)).
The other kinds go over the runtime channel as part of the agent's desired state ([runtime-delivery](runtime-delivery.md)).
A grant change reaches the agent without a restart.
Removing a Connection takes it from every Agent it is granted to.

Every agent gets Contributions for the platform MCP entry and its display name.
Agents holding shared knowledge bases get one MCP entry ([knowledge-bases](knowledge-bases.md)).

### Addressing a Connection

An owner may hold several Connections to one service, such as two GitHub accounts.
The host does not say which one a request means, so each Connection has an **address**.
The address is either a path prefix on the real host or the Connection's **token placeholder**, `platform:conn:<id>`.
Every placeholder an agent sees is that value, so a client that sends it names the Connection.
It strips the address or replaces the placeholder with the real credential, so the upstream sees an ordinary request.
A second Connection never changes the address of the first.

An Agent can **require naming**, and a new Agent does unless its create or kit says otherwise.
Every gateway adds a credential only to a request that names its Connection; injectors leave every other request alone.
This suits an agent whose tools call those hosts with their own credentials.

When an Agent holds several Connections in one group, one is the **default account**.
It is the grant the owner marked **preferred**, else the earliest.
How two GitHub accounts share one host is on [github-connections](github-connections.md#several-github-accounts).
A grant that collides with another Connection without an address is refused.

### MCP servers

A custom MCP server becomes an MCP entry when an Agent holds it.
For OAuth, setup picks a client ID in spec order: user input, then Client ID Metadata Document, else dynamic registration.
Sign-in takes scopes and the resource identifier from Protected Resource Metadata and keeps them for refresh.

The api-server reads the server's **tool list** itself, as an MCP client with the Connection's credential.
It refreshes the list on first use, credential change, and owner request, marking read-only tools.
A read that fails keeps the old list and says why.

### Tool access

**Tool access** is what one Agent may do with the tools of one MCP Connection, and it belongs to the grant.
Each tool has a **tool rule**: allow sends the call, ask holds it for the owner, and block refuses it.
A grant holds one rule for the read tools, one for every other tool, and any tool with its own rule.
A tool the server adds later follows the rule for every other tool.

Tool rules are stored in a table of their own, one rule per row, not on the grant or the Connection.
A row names an Agent and a Connection, and either a group of tools (the read tools, or every other tool) or one tool.
Its mode is allow, ask always or block, and its origin says who set it; ask once and rules per operation are reserved for later.
A row with no Agent is the Connection's tool mode, and a grant's rows go with the grant.
The Connection still stores the tools it last read from the server: they, or the Template's own read list, decide which tools are read tools.

A grant that sets no access follows the Connection's **tool mode**: read only, needs approval, or allow all.
A new grant starts at the stricter of a safe start and that mode.
The safe start allows the read tools and asks for the rest.
Setting the mode clears each grant's own access, so all Agents follow it.

The gateway enforces tool access on the Connection's MCP host ([security-and-credentials](security-and-credentials.md)).
A blocked tool gets an error the agent can read.
A tool that asks creates a **tool-call approval**, beside network approvals and in Slack ([slack-owner-requests](slack-owner-requests.md)).
The owner approves or denies once; nothing is remembered.
No answer within the hold window refuses the call.
A custom MCP server with no auth has no Secret: every tool passes.

### Channel limit

An owner may limit a grant of a Slack Account to some **Slack channels**, by their ids.
No tool mode or tool access change lifts it.
Every request to that host is held to it: a channel read gets the grant's rule only for one of those ids, and any other tool call is refused.
It sends only `initialize`, `ping`, `tools/list`, `tools/call` and notifications, and refuses every other method.
A credential there with no MCP entry reads nothing: the gateway sends no bodies to check.
Only a person signed in sets or clears one.
Only a person signed in grants a Slack Connection to any Agent ([granting](granting.md#a-slack-connection)), so taking a limited grant away needs nobody signed in.

## Guarantees

- A machine never holds a Connection's real credential; only the gateway pod mounts it.
- Every Contribution kind travels on exactly one rail.
- A rotation keeps the Connection's identity, Contributions and grants.
- A secret-entry link works only for the user who asked for it, and no reader gets the secret back.
- An agent's own secret request reaches only hosts its template presets.
- An unaddressed request where two Connections compete never gets a guessed credential.
- A new grant never starts looser than its Connection's tool mode.
- Only the owner sets a grant's tool access or channels, and every change is written to the security log.
- A channel limit holds through any change of a grant's tool mode or tool access.
- The gateway reads tool access on every request, with no cache; an access it cannot read blocks every tool.
- Approve once sends at most one call, and only while the Agent still holds the Connection.
- Setup and tool-listing requests refuse redirects.
- Connection setup rejects embedded credentials in MCP URLs, host inputs and discovered OAuth endpoints.
- Connection setup reaches private or cluster addresses, private S3 and GitHub hosts included, only when `connections.outbound.allowPrivateTargets` is on.
  Catalog, price and balance refreshes follow it too.
- A provider key check whose host resolves to a refused range reports unverified and allows saving.
- A failed OAuth callback says fixed text and a recognized code, never the provider's words.

## Related

- [connection-presets](connection-presets.md): what each shipped template gives an agent.
- [grant-scopes](grant-scopes.md): the scope of a grant.
- [github-connections](github-connections.md): GitHub sign-ins, App installations and several accounts.
- [credential-gateway](credential-gateway.md): how the gateway adds and signs credentials.
- [runtime-delivery](runtime-delivery.md): how the runtime channel delivers Contributions.
- [security-and-credentials](security-and-credentials.md): the egress gate and the trust model.
