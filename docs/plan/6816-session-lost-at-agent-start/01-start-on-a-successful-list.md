# 01 — Start the harness on a successful model list

**Part of:** A client connected to a new agent loses its session seconds after the agent starts — see [README](./README.md)

## Context

Today the spawn wait ends when the first listing finishes, also when it failed, and the lease cuts the wait at 5 s.
So a new agent whose first listing fails starts its harness with no models, and the late list restarts it and drops every connected client.
This slice makes the spawn wait hold until every granted Connection has a list, retries a failed listing every second while the wait is open, and bounds the wait once at 10 s.

## Implementation plan

Apply the `/typescript-engineering` skill (code mode) throughout.

1. **Model Catalog: the wait window** (`packages/agent-runtime/src/modules/model-catalog/services/model-catalog.ts`).
   - Add a dep for the wait limit, beside `retryMs`.
   - Open a **wait window** at the first `rebuild()` that runs with the env ready, and again in `refreshForEnvChange()`.
     On a new machine the env arrives after boot, so the first listing starts from `refreshForEnvChange()`.
   - Close the window when every granted Connection has a list, or when the limit passes since the window opened.
     A provider "has a list" when its status is `listed` or it keeps entries.
     A provider with status `unsupported` never holds the window.
     A native listing (the `native` map) has a list when it holds ids or did not fail.
   - Check the close condition after `restore()` too.
     A wake whose kept file covers every granted Connection must not wait.
   - `settled()` awaits the first listing as today, then the open window, then any `spawnGate`.
   - Keep `listed()` unchanged.
     The trigger driver (`runtime-channel/drivers/trigger-plugin.ts`) and the catalog endpoint (`model-router/services/catalog-endpoints.ts`) keep their meaning.
2. **Model Catalog: retries during the window.**
   - In `scheduleRetry()`, use a 1 s delay while the window is open and a Connection has no list.
   - When the window closes, go back to the existing backoff, from `retryMs.initial`.
   - A listing that succeeds must not wait for a pending retry to close the window: close it at the end of the `rebuild()` that lists the last Connection.
3. **One wait limit** (`packages/agent-runtime/src/server.ts`, `packages/agent-runtime/src/modules/acp/compose.ts`).
   - Pass `FIRST_LISTING_WAIT_MS` (10 s) to `createModelCatalog` as the wait limit.
   - Pass the same constant through the ACP compose options to `createAcpRuntime` as `spawnWorkTimeoutMs`.
     Nobody passes that option today, so the lease cuts the spawn wait at its 5 s default (`DEFAULT_SPAWN_WORK_TIMEOUT_MS` in `acp-runtime.ts`).
   - Decide whether the `Promise.race` in `beforeSpawn` still earns its place once the catalog bounds its own wait.
     Production must read one constant, not two.
4. **Comments.**
   Update the `UNIT_BOUNDARY_DESCRIPTION` of `createModelCatalog` and the description of the spawn-work bound in `harness-lease.ts` where they describe the old wait.
   Follow [`docs/guidelines/comment-guidelines.md`](../../guidelines/comment-guidelines.md).
5. **Architecture page** (`docs/architecture/harness-config.md`, section "The Model Catalog").
   - Add the rule: a harness spawn waits until every granted Connection has a list, from this boot or kept from an earlier one, for at most 10 s.
   - Add that a failed listing is retried every second during that wait.
   - Consider one line under Guarantees, and update `Last verified`.
   - Put each sentence on its own line, then run `mise run fix:markdown`.
6. **Existing tests.**
   Do not add tests.
   Run the suite and update only the tests that encode the old wait or the old retry delay.
   Likely candidates:
   - `packages/agent-runtime/src/__tests__/unit/model-catalog.test.ts`: "retries a failed listing from the shortest delay after every env change"
   - `packages/agent-runtime/src/__tests__/unit/model-catalog-boot.test.ts`: the boot and settle cases
   - `packages/agent-runtime/src/modules/acp/services/acp-runtime/__tests__/acp-runtime-boot-work.test.ts`: only if the lease default changes

## Acceptance criteria

- [ ] With no kept list, a first listing that fails and succeeds within 10 s starts the harness once, after the success, with the full list.
- [ ] In that case the runtime log shows no `recycling harness to apply env change`.
- [ ] A wake whose kept file covers every granted Connection starts the harness without waiting for the listing, as before.
- [ ] A Connection that never lists holds the spawn for at most 10 s; then the harness starts with what the catalog has.
- [ ] While the wait is open, a failed listing is retried about every second.
- [ ] After the wait closes, retries follow the old backoff (2 s, doubling up to 5 min).
- [ ] An env change that grants a new Connection holds the next spawn the same way.
- [ ] `listed()`, the trigger driver's wait and the catalog endpoint behave as before.
- [ ] `docs/architecture/harness-config.md` states the wait and its limit, with a new `Last verified` date.
- [ ] `mise run //packages/agent-runtime:check`, `mise run //packages/agent-runtime:test` and `mise run check:comment-types` pass.

## Smoke test

1. Run the existing checks: `mise run //packages/agent-runtime:check`, `mise run //packages/agent-runtime:test`, `mise run check:comment-types`.
2. Bring up the local cluster with this branch's agent-runtime, following the `cluster-ops` skill.
   Confirm that the machine runs the new code, for example by a grep of the bundled runtime for the new retry delay.
3. Ask the user before the next step: it changes the network of the Lima VM.
   In `mise run cluster:shell`, resolve the host of a provider Connection the `dev` user has.
   Add a marked rule: `sudo -n iptables -I FORWARD 1 -d <ip> -p tcp -m comment --comment smoke-6816 -j REJECT --reject-with tcp-reset`.
   The agent's gateway then answers the listing with `503 upstream connect error`.
4. Create a new agent with that Connection.
   About 4 s after its machine starts, delete every rule marked `smoke-6816`.
   If the machine hangs on *Starting* while the rule is in place, add the rule just after the machine starts instead.
5. Read the agent's runtime log (`cluster-ops` shows where).
   Expect at least one `listing unavailable` line, then `N model(s)`, then the first harness start.
   Expect no `recycling harness to apply env change`.
6. As soon as the agent is ready, connect with `dam chat <agent>` and send a prompt.
   The connection must stay open and the prompt must get an answer.
7. Repeat with the rule kept for 20 s.
   Expect the harness to start about 10 s after the first listing, with no models.
   The later restart is the open second point of #6816, not a defect of this slice.
8. Delete every `smoke-6816` rule and check that `iptables -S | grep smoke-6816` prints nothing.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
