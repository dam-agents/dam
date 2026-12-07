# A client connected to a new agent loses its session seconds after the agent starts

> Working plan — temporary, committed on the feature branch.
> Deleted once the feature ships.

**Issue:** https://github.com/dam-agents/dam/issues/6816

## Goal

A new agent asks its model providers for their model lists before it starts its harness.
When the first listing fails and a retry succeeds a few seconds later, the harness starts today with no models.
The late list then makes the runtime restart the harness.
That restart closes every connected client's socket with `1011 agent recycled for env change`.
A framework that starts agents and connects to them at once loses its session on almost every run.

After this change, a failed first listing that recovers within the spawn wait does not affect the user.
The harness starts once, with the full model list.
No restart follows, so a client that connected early keeps its session.

This PR fixes the first point of the issue ("startup does not wait for a successful listing").
The second point, a restart that drops a connected client after an outage longer than the wait, stays open on #6816.

## Approach

Read [`docs/architecture/harness-config.md`](../../architecture/harness-config.md) (The Model Catalog) and [`docs/architecture/sessions.md`](../../architecture/sessions.md) (Harness Leases) first.

Three parts of `agent-runtime` take part:

- **The Model Catalog** (`packages/agent-runtime/src/modules/model-catalog/services/model-catalog.ts`) lists every granted provider Connection.
  It keeps a Connection's last good list when a listing fails, and it tries again with a backoff (2 s, doubling up to 5 min).
  It keeps the list it last used on the agent's home volume (`model-catalog.json`) and restores it at boot.
  `settled()` is the promise the spawn waits on.
  Today it resolves when the first listing **finishes**, also when that listing failed.
- **The spawn wait** (`beforeSpawn` in `packages/agent-runtime/src/server.ts`) races `settled()` against `FIRST_LISTING_WAIT_MS` (10 s).
- **The Harness Lease** (`packages/agent-runtime/src/modules/acp/services/acp-runtime/harness-lease.ts`) holds the first spawn until `beforeSpawn` resolves, but at most `spawnWorkTimeoutMs`.
  Nobody passes that option, so its default of 5 s (`DEFAULT_SPAWN_WORK_TIMEOUT_MS` in `acp-runtime.ts`) applies.
  So today the spawn waits at most 5 s, not 10 s.
  PR #4662 set the 5 s limit, so that a wake does not wait for a listing through a gateway pod that has just started.
  It measured such a listing at 0.5 to 10 s.

The change:

1. The spawn wait holds until **every granted Connection has a list**, from this boot or from the kept file, or until the wait limit passes.
   A wake with a kept list for every Connection therefore still starts at once, as PR #4662 wants.
   Only a new agent, or a Connection that has never listed, waits.
2. While the wait is open, the catalog tries a failed listing again every 1 s.
   When the wait closes, the existing backoff applies again.
3. One wait limit of 10 s, set once.
   The lease's 5 s default no longer cuts the catalog's wait short.

Why the harness must start with the list: it reads some values only at spawn (`packages/agent-runtime/src/modules/model-router/domain/harness-env.ts`).
Examples are the default model names, the context window, and the auto-mode classifier model.
`watchHarnessCatalog` (`packages/agent-runtime/src/modules/model-catalog/services/harness-catalog-watch.ts`) restarts the harness when those values change.
A harness that starts with the full list sees no change, so no restart follows.

The coupling between modules does not change.
The catalog owns the rule for what "has a list" means, the lease stays a generic gate, and `server.ts` (the composition root) sets the limit.

## Decisions taken while planning

- **Scope is the startup wait only** (option C).
  Keeping a connected client through a restart is a larger change to what a restart does for every reason, and it needs its own design.
  Deferring the restart while a client is attached was rejected: the harness would then run with a wrong context window for the whole run.
- **The wait continues on every listing error**, 401 and 404 included.
  A 401 can pass by itself: with one gateway pod per owner, the gateway can miss a credential that is new to the pod for a moment ([`credential-gateway.md`](../../architecture/credential-gateway.md)).
  The cost: a spawn with a Connection that never lists waits the full limit.
- **One limit of 10 s**, not the lease's 5 s.
  It applies only when a Connection has no list yet, and 5 s misses part of the 0.5 to 10 s range that PR #4662 measured.
- **The 503 most likely comes from the agent's own gateway pod**, which the controller starts first "because it starts slower" ([`agent-lifecycle.md`](../../architecture/agent-lifecycle.md)).
  The one log line in the issue does not prove it.
  The change covers the case whatever the cause.

## Conventions & glossary

- **Harness:** the coding agent program in the agent's machine, for example Claude Code.
- **Harness Lease:** the runtime's hold on one harness process ([sessions](../../architecture/sessions.md#harness-leases)).
- **Listing:** one request for a Connection's model list.
  A Connection **has a list** when its listing succeeded in this boot, or when the kept file restored models for it.
  A Connection the catalog marks `unsupported` never lists, so it never holds the wait.
- **Spawn wait:** the hold between the env arriving and the first harness spawn (`beforeSpawn` and the lease's spawn-work gate).
- **Restart / recycle:** the runtime stops the harness and starts a new one; today this closes every connected socket.
- Apply the `/typescript-engineering` skill (code mode) to every server-side change.
- Do not author new tests.
  Update the existing tests that encode the old wait and retry, and verify the rest by hand.
- Follow [`docs/guidelines/comment-guidelines.md`](../../guidelines/comment-guidelines.md) when you change a `UNIT_BOUNDARY_DESCRIPTION`, and run `mise run check:comment-types`.

## Whole-feature smoke test

The feature is one sub-issue, so its smoke test in [`01-start-on-a-successful-list.md`](./01-start-on-a-successful-list.md) is the whole-feature smoke test.

## Delivery

The sub-issue is one atomic commit.
The feature lands as a single PR that refers to https://github.com/dam-agents/dam/issues/6816 and leaves it open for its second point.
