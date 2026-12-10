# Secrets

Last verified: 2026-12-10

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

`mise run check:secrets-baseline` runs IBM Detect Secrets, the scanner IBM requires, the way its guide sets a pipeline up.
It scans every tracked file against [`.secrets.baseline`](../../.secrets.baseline), then fails on three kinds of finding:

- one without an audit, which is every finding the baseline does not list yet;
- one a person marked as a real credential in the audit;
- one that is live: the scan sends a token it finds to the service that issued it, and the service accepted it.

The baseline lists each known finding by file, type and hash, never the value, with the answer of its audit.
A finding keeps its audit when its line moves, so the baseline needs a commit only for a new finding.

## The commit hook

IBM's guide also asks for the scan before a commit, on each developer's machine.
[`.pre-commit-config.yaml`](../../.pre-commit-config.yaml) holds the hook, and one command turns it on in a checkout:

```sh
pre-commit install
```

The hook scans the staged files and stops a commit that adds a finding.
When only the line of a known finding moved, it updates the baseline and stops once: stage `.secrets.baseline` and commit again.

## A finding

A real credential is revoked first, at the service that issued it, and then removed.
Removing it from the code does not make it safe, because it stays in the history.

A value that only looks like a credential (a test fixture, an example in a page) is recorded as false, for the scanner that reported it:

- gitleaks: a `gitleaks:allow` comment on its line.
  A file that cannot hold a comment, a JSON file for one, takes a line `file:rule:line` in `.gitleaksignore` instead.
  Leave the commit hash out of that line: a squash merge gives the commit another hash, and the check would fail on `main`.
- Detect Secrets: `mise run secrets:baseline` adds the finding to the baseline, and `mise run secrets:audit` asks about each finding without an audit.
  Answer for the value you read, then commit `.secrets.baseline`.
  A `pragma: allowlist secret` comment on the line keeps the finding out of the baseline instead.
