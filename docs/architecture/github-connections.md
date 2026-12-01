# GitHub Connections

Last verified: 2026-12-01

## Overview

GitHub reaches an Agent through three kinds of [Connection](connections.md): a personal access token, a sign-in made through a GitHub App, and a GitHub App installation.
A token is an ordinary Connection.
A sign-in and an installation hold a credential that reaches far more than one Agent should get, so each is a *parent* whose own credential no Agent gets: an Agent holds either through a grant that carries its scope, or through a Connection made from it, each with a token for that scope alone.
This page owns those two parents, the Connections made from them, and how an Agent that holds several GitHub accounts uses them; the credential mechanics are in [security-and-credentials](security-and-credentials.md).

```mermaid
flowchart LR
  signin[GitHub sign-in: user + refresh token]
  install[GitHub App installation: private key]
  c1[Connection: one account, some repositories, read]
  c2[Connection: full access]
  c3[Connection: some repositories, some permissions]
  a1[Agent A]
  a2[Agent B]
  signin --> c1
  signin --> c2
  install --> c3
  c1 -->|grant| a1
  c2 -->|grant| a2
  c3 -->|grant| a1
```

## Sign-ins and installations

A **GitHub App** installation is the JWT-signed counterpart of a [client-credentials](connections.md#connection) Connection: its tokens are minted and refreshed the same way, but the exchange is signed with a private key rather than paid for with a client secret.
The user supplies the app id, installation id, and a PEM private key; the platform signs a short-lived JWT, and the save proves the key by minting a token for the whole installation and revoking it again.
When GitHub refuses the mint or the installation read, the error names the input at fault — an App ID with no app behind it, a private key of another app, an installation the app does not have — from GitHub's status and message, so the user knows which value to fix.
The private key never leaves the api-server; the tokens minted with it inject on the same GitHub hosts as a personal access token.

A **GitHub sign-in** made through a GitHub App holds a user token rather than an installation token, and its refresh token.
GitHub rotates the refresh token on each use, so exactly one Connection owns it, and the new one is stored before anything is derived from the new user token.

**Connections made from a sign-in or an installation.** A GitHub sign-in and a GitHub App installation are each a *parent*: a Connection that holds the credential, which no Agent's gateway ever gets.
**A sign-in given to an Agent.** A grant of a sign-in carries the Agent's scope, an account and optionally repositories and permissions there, or none, which reaches all the sign-in does.
Either way the grant names a **grant token**: a token GitHub derives from the sign-in's user token for that scope, or a copy of the user token for a grant with no scope, recorded with the sign-in and kept in a derived Secret with the sign-in's injection.
Grants with the same scope share one grant token, so GitHub is asked once per scope; a grant token no grant names any more is removed with its Secret, and the sign-in's renewal gives every grant token one from the new user token.
A sign-in that has not finished cannot be given to an Agent, since there is no user token to give a token from.
Every way an Agent gets a GitHub account ends in such a grant: the owner adding it on the Agent's Connections, a starter kit's setup, which names the scope with the create, an Agent's own request for an App installation, and `dam connection scope <account> --agent <agent>`.
A new Agent's first spec never names an account: its grant is written once the Agent exists, with its token, so the gateway never mounts the account's own Secret.
A grant token GitHub refuses to renew, because its scope is no longer covered, is marked on its record; each Agent whose grant names it is shown *GitHub refused this access* on its row, until the owner changes what the Agent reaches or the token renews again.
**An installation given to an Agent.** A grant of an App installation carries repositories and permissions, or none for the whole installation, and names an installation token minted for that scope with the App's key, shared by grants with the same scope and kept in a derived Secret of the installation's.
Installation tokens last an hour, so issuing one moves the installation's renewal date up to its expiry, and the renewal mints every grant token of a due installation again; a token GitHub fails to give is tried again in a few minutes without marking the installation failed, and a new App key mints every grant token again at once.
A scope names at least one repository or permission, so an empty one never stands for the whole installation.
The App's key stays in the installation's own Secret, which no gateway gets.
**Connections an earlier release made.** A Connection made from a sign-in or an installation becomes a grant of that parent.
An hourly pass gives each Agent that held one a grant of the parent with exactly that Connection's scope, or none where the Connection named full access, and the very token the Connection held, copied into a derived Secret of the parent, so GitHub is asked nothing and no token is made for a scope no Connection had.
An Agent that held several Connections of one parent keeps one, its default or else the one it was given first, and scopes are never combined, since a combination would reach what neither did.
An Agent that already holds the parent keeps that grant as it is, a Connection no Agent held leaves no grant, and one that names neither a scope nor full access is left alone, with its grants.
The converted Connections are then removed with their Secrets, and a pass that stops part way is finished by the next.
An Agent holds a Connection made from it, with its own scope and its own per-Connection Secret holding only its own token, so one sign-in backs a read-only Agent and a read-write Agent side by side, and each grant says what it reaches.
Names are unique among a user's parents and among their other Connections, so a parent may share its name with its first Connection.
The scope is chosen against what the credential reaches, read back from GitHub with the parent's credential: for a sign-in, one account the app is installed on and optionally repositories and permissions there, which needs the sign-in first, since before consent there is nothing to read; for an installation, repositories and permissions.
GitHub refuses a token that names a repository the credential cannot reach, so an edit drops a chosen repository that a complete listing no longer shows; a partial listing keeps the chosen repositories it does not show.
An edit whose drop would leave no repository is refused until the user picks one or full access, since a scope naming no repository reaches everything the credential does.
Full access — everything the sign-in reaches through the app, or the whole installation — is a scope named on purpose, never what a Connection gets by naming nothing: one that names neither is refused, at create and on every edit.
No Connection exists after a sign-in until the user picks one, and the user may put that off; a save of an installation that names a scope or full access makes the installation and its first Connection at once, one that names neither — the user chose to make no Connection yet — makes the installation alone, and an Agent's own secret request may name only a scope.
A sign-in's Connection injects a scoped token GitHub derives from the user token, authorized by the app's client secret, or the user token itself for full access; a renewal of the sign-in, a re-consent, and an edit of the scope give the Connections a token from the current user token, under the sign-in's refresh lock, and the sign-in renews before the earliest expiry among them.
A scope GitHub refuses parks that one Connection as expired without costing the sign-in or its siblings anything, and never falls back to a wider token.
A token GitHub fails to give without refusing it — a server error, or no answer — parks nothing: that Connection is retried on the same widening backoff the refresh loop keeps for any renewal, held on the Connection, and the sign-in renews again by that retry, so one transient error costs minutes rather than the user token's lifetime; a refusal on a later try parks it as above and ends the retries.
A narrowed token still never does more than the user could.
An installation's Connection mints its own installation token with the installation's key, and the refresh loop renews it like any minted token; a new key is given to the installation only, proven the same way, and every Connection made from it mints again with it.
When the refresh loop finds that GitHub refuses the installation's key, it marks the installation expired as well, so the installation asks for a new key and the Connections made from it read paused until it gets one; a key replaced while that mint was out is never marked, and a refused scope or a removed installation fails only the one Connection.
A sign-in lists where its app is installed — each organization or user account, whether the install covers all its repositories, and whether it is suspended — read with its own user token when its card is shown and again when the user comes back to the page, never stored on the Connection, so an install made on GitHub shows up without changing it, and a sign-in whose app is installed nowhere says so.
Re-authentication and credential rotation act on the parent; removing the parent removes every Connection made from it and delivers to every Agent that held one.
Connections that predate the split each became a parent plus one Connection that kept its identity, name, grants and Secret, which it now shares with the parent; one never narrowed says full access rather than being narrowed silently, so no Agent lost access.

## Several GitHub accounts

`gh` takes a host rather than a URL and reads one `GH_TOKEN` ahead of its own config, so two GitHub Connections on one host cannot both hand the Agent that env.
When an Agent holds two or more, the platform stops contributing `GH_TOKEN` for them and writes gh's own multi-account hosts file instead: one account per Connection, named after the Connection, each under its token placeholder.
The Agent switches with `gh auth switch`, and `git` follows the active account through gh's credential helper, so both identities work from one shell.
The account active on delivery is the [default account](connections.md#addressing-a-connection) of the host's group: the grant the user marked preferred on the Agent, or the earliest.
The commit identity git uses follows that default too: the active account's name and email when it has one — an account that signed in with a token or as an App has none — and switching with gh changes which account authenticates, not whom the commits name.
Because the env is gone, the platform states gh's availability explicitly in that case, and the runtime's own GitHub client reads the active token from the same file.
The Agent learns all of this from a skill every agent image ships, `platform-github`: how to list its accounts, how to switch or act as one for a single command, and what the gateway's refusal means.
A GitHub Enterprise Server is a separate case: `gh` reads `GH_ENTERPRISE_TOKEN` for such a host and never `GH_TOKEN`, which it reserves for github.com and `ghe.com` tenants, so a Connection to an Enterprise Server hands the Agent `GH_ENTERPRISE_TOKEN` and never competes with a github.com account for one env.

## GitHub Enterprise hosts

An install may offer several GitHub Enterprise hosts, each with the GitHub App registered on it, set in the chart values as maps keyed by hostname, so a values file adds, changes or drops one host without restating the others ([`helm/values.yaml`](../../helm/values.yaml)).
The sign-in's connect form asks which host, from the offered hosts or another host the user names, and a sign-in authorizes, renews and narrows with the app of its own host; another host has no app the install registered, so the user brings their own, client ID and secret, and the api-server refuses one without its secret.
A token or an app installation lists the offered hosts when there are two or more, and takes any host otherwise.
With the feature off, one host keeps the single-host form, where that host and its app are presets.
The install can also retire a host its users have moved away from.
No new Connection is made on a retired host, by sign-in, token or installation, and an existing one stays, reads disconnected with the retired host named, and cannot be authorized there.
A GitHub Enterprise sign-in moves to another offered host: the sign-in and every Connection made from it are rewritten to inject on the new host only, keep their names, grants and scopes, drop the tokens of the old host, since a token is never assumed valid on another host, and read expired until the user authorizes the sign-in on the new host; the move is written before the authorization, so a user who stops there signs in again from the sign-in's card.
The sign-in then uses the app the install registered on the new host, even where it had a user's own app before.
A narrowed Connection keeps a scope that names an account of the old host, which GitHub refuses on the new one, so after the authorization it reads expired until its scope is picked again; a full-access one works at once.
Tokens and installations do not move: they are made again on the new host.
The UI's host picker, and the move of a sign-in whose host still works, stay behind the `github-enterprise-hosts` internal feature; a sign-in on a retired host offers the move without it, since retiring is the operator's act, and the api-server enforces the host list and the retired hosts for every caller.
