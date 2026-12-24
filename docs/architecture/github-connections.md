# GitHub Connections

Last verified: 2026-12-24

GitHub reaches an agent through three kinds of [Connection](connections.md): a personal access token, a sign-in made through a GitHub App, and a GitHub App installation.
A token is an ordinary Connection.
A sign-in or an installation reaches far more than one agent should get, so each is a **parent**, whose own credential no Agent gets.
An Agent holds a parent through a grant with its own scope, and its gateway sends a token made for that scope.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/github-connections-parents.dark.svg">
  <img src="../diagrams/github-connections-parents.light.svg" alt="A GitHub sign-in and an App installation each back several grant tokens, one per scope, and each Agent's grant names the token of its scope">
</picture>

## How it works

The gateway adds a github.com Connection's token on four hosts: the API, github.com for `git` over HTTPS, the raw file host, and the upload host for attachments.
The agent holds only the Connection's placeholder ([credential-gateway](credential-gateway.md)).

### Personal access tokens

An install offers tokens only when `connections.githubPersonalAccessTokens` is on in the chart values ([`helm/values.yaml`](../../helm/values.yaml)); it is off by default.
With it off, the catalog still names both token templates, for github.com and for GitHub Enterprise, but marks them turned off, so no connect form offers them.
The api-server refuses a new token Connection, a new value for an existing one, and a secret-entry link for either, from every caller.
A token Connection made while tokens were on keeps working.
Its row says that tokens are off and that the owner connects GitHub through the sign-in or an App instead.

### Sign-ins and installations

A **GitHub App installation** works like a client-credentials Connection, but signs its token exchange with a private key.
The user supplies the app id, the installation id and the private key.
The save proves the key by minting a token, and a refusal names the input at fault.
The private key never leaves the api-server.

A **GitHub sign-in** holds a user token and its refresh token.
GitHub replaces the refresh token on each use, so exactly one Connection owns it.

An owner connects a parent whole, and connecting it gives it to no Agent.

### A parent granted to an Agent

An owner gives an Agent a parent with a **scope** on the grant, chosen against what the parent reaches ([grant-scopes](grant-scopes.md)).
For a sign-in, the scope is one account the app is installed on, and optionally repositories and permissions there.
For an installation, it is repositories and permissions.
**Full access** is a grant with no scope: it covers everything the parent reaches, and the owner picks it on purpose.
A scope that names nothing is refused, because it would reach everything.
So one sign-in can back a read-only agent and a read-write agent side by side.

The grant names a **grant token**, its derived credential, made for that scope.
For a sign-in, GitHub narrows it from the user token, and full access gets a copy of the user token.
For an installation, the platform mints it with the App's key.
Grants with the same scope share one grant token.
The parent's renewal renews every grant token, and a token that no grant names is removed.

Every way an Agent gets a GitHub account ends in such a grant.
The owner chooses it on the Agent's Connections, with `dam connection scope`, or while setting up a [starter kit](starter-kits.md), and an Agent may ask for an installation itself.
A new Agent's grant is written with its token before the Agent itself, so its gateway never mounts the parent's own Secret.

A scope GitHub refuses marks only the Agents whose grants name that token, and the platform never falls back to a wider token.
A key GitHub refuses marks the installation expired, until it gets a new key.
Signing in again and rotating a key act on the parent.
Removing a parent takes it from every Agent that holds it, with its grant tokens.

### Several GitHub accounts

`gh` reads one token env for github.com, so two GitHub Connections on one host cannot both use it.
When an Agent holds two or more, the platform writes gh's own multi-account hosts file instead.
It holds one account per Connection, named after the Connection, each under its placeholder.
The agent switches with `gh auth switch`, and `git` follows the active account through gh's credential helper.

The account active on delivery is the [default account](connections.md#addressing-a-connection): the grant the owner marked preferred, else the earliest.
The commit identity follows the default account when that account has a name and an e-mail address.
Switching with gh changes which account authenticates, not whom the commits name.
Every agent image ships the `platform-github` skill, which tells the agent how to list and switch its accounts.

A GitHub Enterprise Server host has a token env of its own in `gh`.
So an Enterprise Connection never competes with a github.com account.

### GitHub Enterprise hosts

An install may offer several GitHub Enterprise hosts, each with the GitHub App registered on it, set in the chart values ([`helm/values.yaml`](../../helm/values.yaml)).
A sign-in's connect form asks which host, from the offered hosts or another the user names.
On a host the install did not register, the user brings their own app.

An operator can **retire** a host.
No new Connection is made there, and an existing one reads disconnected.
A GitHub Enterprise sign-in can **move** to another offered host, with every grant of it.
The grants stay, the old host's tokens are dropped, and the sign-in reads expired until the user signs in on the new host.
A narrowed grant gets its scope chosen again there, because GitHub's accounts differ between hosts.
Tokens and installations do not move; the user makes them again on the new host.

## Guarantees

- No gateway gets a parent's own credential; a grant of a parent sends a token made for its scope.
- Full access is a grant with no scope, chosen on purpose; a scope that names nothing is refused.
- A narrowed token never does more than the user could.
- A refused scope fails one grant token and never falls back to a wider token.
- A GitHub App's private key never leaves the api-server.
- A token is never assumed valid on another host.
- With personal access tokens off, no caller makes a token Connection or replaces a token's value.

## Related

- [connections](connections.md): the Connection model, addressing and default accounts.
- [grant-scopes](grant-scopes.md): a grant's scope and its derived credential.
- [connection-presets](connection-presets.md#app-preset-github-enterprise): the GitHub Enterprise preset.
- [credential-gateway](credential-gateway.md): how the gateway adds the token on each GitHub host.
- [skills](skills.md): skill sources read through the agent's GitHub token.
