# GitHub hosts backfill — operations

Last verified: 2026-12-01

The one-off step that gives existing github.com Connections a host their Templates inject on since they were made.
The release that adds `uploads.github.com`, where `gh ... --attach` uploads, needs it once on every install.

## Why a script

A Connection keeps the injections it was made with, in its row and in its per-Connection Secret ([github-connections](../architecture/github-connections.md)).
The gateway builds a host's chain from the Secret's `agent-platform.ai/injection-hosts` annotation and reads the token from the Secret's SDS file for that host.
A database migration changes the rows only, so it cannot give the gateway the new host.
A token's Secret is never written again unless its owner rotates it, so waiting for the next token write does not work either.

## What it does

`dist/js/github-hosts-cli.js`, in the api-server image, does this for each github.com Connection that lacks an injection of its Template:

1. It writes the Secret again: the new host's SDS file, a copy of the `api.github.com` file, which carries the same token in the same Bearer header, and the new annotation.
2. It adds the injection to the row.
3. It delivers to every Agent that holds the Connection: the Agent gets an allow rule for the host, and the outbox sweep redelivers its runtime state within a minute.

A sign-in or an installation gets the injection in its row, so what is made from it later copies it; its own Secret, which holds the refresh token or the App's key and reaches no gateway, is not written.
The Secret of each token of its grants, which the gateway of every Agent holding it mounts, is written as in step 1, and those Agents are delivered to as in step 3.
Each Connection is written under the lock its token writers hold, so a renewal at the same time loses nothing.
No Connection is reconnected, and a rerun does nothing.

## When and how to run it

Run it once on each install, dev first, then prod, after the release that carries it is rolled out.
It reads the Templates of the image it runs in, so it must run from the new api-server image.

```sh
kubectl exec deploy/<release>-apiserver -n <release namespace> -- node dist/js/github-hosts-cli.js --dry-run
kubectl exec deploy/<release>-apiserver -n <release namespace> -- node dist/js/github-hosts-cli.js
```

The dry run logs each Connection it would change, with its owner, the hosts and the number of Agents, and writes nothing.
The real run logs the same lines and a count on stderr.
A second dry run that reports `0 connection(s)` shows that the install is done.
