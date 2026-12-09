# Secrets

Last verified: 2026-12-09

## Storage

CI/CD secrets (Quay registry credentials, deploy tokens) are stored as GitHub **repository secrets** and referenced in workflow files.
No secrets are checked into the repo.

## Scanning

GitHub **secret scanning** with **push protection** is enabled on the repository.
Push protection blocks commits that contain recognized secret patterns (API keys, tokens, private keys) before they reach the remote — the push is rejected and the author is notified.

Alerts for any secrets that bypass push protection surface in **Settings → Code security → Secret scanning**.

## Checks in CI

Two checks of `mise run check` fail a pull request that adds a credential, and both run on a developer's machine too.

`mise run check:secrets` runs gitleaks over every commit that `HEAD` reaches.
A credential that a later commit removed still fails the check: it stays readable in the history, and removing the line does not revoke it.
[`.gitleaks.toml`](../../.gitleaks.toml) holds the rules, and [`.gitleaksignore`](../../.gitleaksignore) the reviewed findings of commits already on `main`.

`mise run check:secrets-baseline` runs IBM's fork of detect-secrets over every tracked file, and fails on a finding that [`.secrets.baseline`](../../.secrets.baseline) does not list.
The baseline lists each known finding by file, type and hash, never the value.
The check compares by those three, so a finding that moved to another line needs no update of the baseline.

## A finding

A real credential is revoked first, at the service that issued it, and then removed.
Removing it from the code does not make it safe, because it stays in the history.

A value that only looks like a credential (a test fixture, an example in a page) is marked instead:

- for gitleaks, a `gitleaks:allow` comment on its line;
- for detect-secrets, a `pragma: allowlist secret` comment on its line, or `mise run secrets:baseline`, which records every current finding in the baseline.
  Read each new finding before running it.
