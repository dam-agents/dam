# Connections

Last verified: 2026-12-07

A **Connection** is everything an agent needs to talk to one external service: a credential, the hosts to reach, config files, MCP entries and skills.
An owner makes it from a **Connection Template**, a catalog entry in code, and **grants** it to an Agent.
The grant produces **Contributions**, which the platform delivers to the agent's gateway and machine.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/connections-rails.dark.svg">
  <img src="../diagrams/connections-rails.light.svg" alt="A grant sends its egress Contributions to the egress rules that the gateway checks, and the rest over the runtime channel to the machine">
</picture>

## How it works

### Templates

A premade template, such as GitHub, Anthropic or Figma MCP, ships full defaults: the sign-in flow, hosts, scopes and Contributions.
A custom template (Custom MCP, Custom OAuth, Custom Header) ships the shape, and the user fills in the service.
A template may group into a **Connection Family**, such as `github`, which the catalog shows as one page with several methods.
A [starter kit](starter-kits.md) names a family when it accepts any method of a provider.
A template may also ask for config inputs at connect time, which become extra env Contributions.

### Connections and their credentials

Every Connection has the same shape: an owner, its template, a name, the inputs, the credential state and the Contributions.
A Connection made in an Agent's settings is granted to that Agent as it is made.
The credential takes one of six modes: OAuth, client credentials, GitHub App, header, SigV4 key pair, or none.
The secret sits in a Kubernetes Secret per Connection, mounted on the gateway pod and never in the machine.

Credentials are checked by use before storage where the service allows it.
Minting modes and storage key pairs fail at once when the secret does not work.
GitHub, Kubernetes and model provider tokens are tried against their service, and the result names the account the service reports.
A token that fails its check warns the user, who may save it.
The result and its time stay on the Connection, so a broken credential does not read as healthy.

A stored credential can be **rotated in place**.
Identity, Contributions and every grant stay, and the gateway reads the new value without a restart.
An OAuth credential is renewed by signing in again on the same Connection.
An OAuth token the provider rejects marks the Connection **expired**, and it is not retried until a new credential arrives.
A Connection that acts as a person records **whose account** it uses, asked from the provider with the Connection's own credential.

A secret can also be typed on a **secret-entry page** instead of the requesting client.
The client receives a short-lived single-use link, and the page runs as that user.
The page shows every host the secret will go to before the user types it.
An agent can ask for this page through its platform MCP server, as its owner.
Its request targets only hosts its template presets, and grants the Connection to that agent.
An agent never starts an OAuth sign-in.

### Provider Connections

A **provider Connection** gives an agent its models.
An Agent holds at most one per **provider alias**, the name that prefixes every model the provider serves.
Each session picks its model per turn, and the provider follows from the model's name.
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

Every agent gets built-in Contributions for the platform MCP entry and its display name.
Agents holding shared knowledge bases get one MCP entry covering them ([knowledge-bases](knowledge-bases.md)).

### Addressing a Connection

An owner may hold several Connections to one service, such as two GitHub accounts or two Slack workspaces.
The host alone does not say which one a request means, so each Connection has an **address**.
The address is either a path prefix on the real host or the Connection's **token placeholder**, `platform:conn:<id>`.
Every placeholder the platform hands an agent is that value, so a client that sends it has named the Connection.
The gateway strips the address or replaces the placeholder with the real credential, so the upstream sees an ordinary request.
Adding a second Connection never changes the address of the first.

An Agent can **require naming**, and a new Agent does unless its create or kit says otherwise.
Every gateway adds a Connection credential only to a request that names its Connection, whatever that setting says.
Connection injectors leave every other request alone.
This suits an agent whose tools, containers or browser call those hosts with their own credentials.

When an Agent holds several Connections in one group, one is the **default account**.
It is the grant the owner marked **preferred**, else the earliest grant.
How two GitHub accounts share one host is on [github-connections](github-connections.md#several-github-accounts).
A grant that collides with another Connection without an address is refused.

### MCP servers

A custom MCP server becomes an MCP entry when an Agent holds it.
For OAuth, the platform finds a client at create time in the order the MCP authorization spec gives.
It takes a client ID the user entered, else the platform's Client ID Metadata Document when the server accepts one, else Dynamic Client Registration.
Sign-in takes the scopes and the resource identifier from the server's Protected Resource Metadata.
The Connection stores them so refreshes do not re-read metadata.

The api-server reads the server's **tool list** itself, as an MCP client with the Connection's credential.
It refreshes the list on first use, credential change, and owner request, marking read-only tools.
Setup and tool-listing requests refuse redirects, so a configured MCP URL must be canonical, with no `/mcp` to `/mcp/` hop.
A read that fails keeps the old list and says why.

### Tool access

**Tool access** is what one Agent may do with the tools of one MCP Connection, and it lives on the grant.
Each tool has a **tool rule**: allow sends the call, ask holds it for the owner, and block refuses it.
A grant holds one rule for the read tools, one for every other tool, and any tool with its own rule.
A tool the server adds later follows the rule for every other tool.

A grant that sets no access follows the Connection's **tool mode**: read only, needs approval, or allow all.
A new grant starts at the stricter of a safe start and that mode.
The safe start allows the read tools and asks for the rest.
Setting the mode clears each grant's own access, so all Agents follow the mode.

The gateway enforces tool access on the Connection's MCP host ([security-and-credentials](security-and-credentials.md)).
It reads the request body, finds the tool call, and refuses a blocked tool with an error the agent can read.
A tool that asks creates a **tool-call approval**, shown beside network approvals and in Slack ([slack-owner-requests](slack-owner-requests.md)).
The owner approves or denies once; nothing is remembered.
No answer within the hold window refuses the call.
A custom MCP server with no auth has no Secret, so every tool is allowed.

## Guarantees

- A machine never holds a Connection's real credential; only the gateway pod mounts it.
- Every Contribution kind travels on exactly one rail.
- A rotation keeps the Connection's identity, Contributions and grants.
- A secret-entry link works only for the user who asked for it, and no reader gets the secret back.
- An agent's own secret request reaches only hosts its template presets.
- An unaddressed request where two Connections compete never gets a guessed credential: no Connection credential is added.
- A new grant never starts looser than its Connection's tool mode.
- Only the Connection's owner sets a grant's tool access, and every change is written to the security log.
- The gateway reads tool access on every request, with no cache; an access it cannot read blocks every tool.
- Approve once sends at most one call, and only while the Agent still holds the Connection.
- Setup and tool-listing requests refuse redirects.
- Connection setup reaches private or cluster addresses, including private S3 and GitHub Enterprise hosts, only when `connections.outbound.allowPrivateTargets` is on.
  Catalog refreshes, price refreshes, and balance reads for existing Connections follow the same switch.
- A provider key check whose host resolves to a refused range reports unverified and still allows saving.
- A Connection's OAuth callback that fails answers with fixed text and a recognized code, never the provider's words.

## Related

- [connection-presets](connection-presets.md): what each shipped template gives an agent.
- [grant-scopes](grant-scopes.md): the scope of a grant.
- [github-connections](github-connections.md): GitHub sign-ins, App installations and several accounts.
- [credential-gateway](credential-gateway.md): how the gateway adds and signs credentials.
- [runtime-delivery](runtime-delivery.md): how the runtime channel delivers Contributions.
- [security-and-credentials](security-and-credentials.md): the egress gate and the trust model.
