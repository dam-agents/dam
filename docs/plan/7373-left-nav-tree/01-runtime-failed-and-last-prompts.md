# 01 — A Session reports failed and each person's last prompt time

**Part of:** the left nav tree — see [README](./README.md)

## Context

The tree needs two facts about a Session that the runtime does not report today: whether its last turn failed, and when each person last sent a prompt in it.
This slice makes the runtime's session list carry both.
Nothing reads them yet; slice 03 copies them into the attention record.

## Implementation plan

Apply the `/typescript-engineering` skill.
Read [sessions](../../architecture/sessions.md) first.

### Contract

1. In `packages/agent-runtime-api/src/modules/sessions/schemas.ts`, add `failed` and `lastPrompts` to `sessionSchema`, exactly as the README pins them.
   Both are optional, so a listing from an older runtime still parses.

### Last prompt times

The store already keeps every Sender of a Session: `senders` in `sessionMetaEntrySchema` (`packages/agent-runtime/src/modules/acp/infrastructure/session-metadata-store.ts`), written by `recordSender`, capped at 500 entries.
So no new stored field is needed, and existing Sessions get their times at once.

2. In `packages/agent-runtime/src/modules/acp/domain/session-list.ts`, add `senders` to `SessionMetaLike`, and in `fromEntry` derive `lastPrompts`: one entry for each distinct `sender.sub`, with the newest `at`.
   Put the derivation in a small pure function in the domain layer.
   Follow `starter` → `startedBy` in the same function as the model.
3. `fromHarnessOnly` sets no metadata fields today; leave `lastPrompts` out there.

### Failed

4. Add `failed: z.boolean().optional().catch(undefined)` to `sessionMetaEntrySchema`.
5. Add two store methods beside `startRun` and `finishRun`: one that marks a Session's turn as failed and one that clears the mark.
   Both do nothing when the Session has no entry, like `recordSender`.
6. Wrap both in `notifyingSessionMetadataStore` (`packages/agent-runtime/src/modules/acp/services/session-changes.ts`) so each calls `changes.notify()`.
   Without this the api-server's watcher does not re-read the list.
7. Map the stored flag to `failed` in `fromEntry`.
8. Set and clear the mark in `packages/agent-runtime/src/modules/acp/services/acp-runtime/acp-runtime.ts`:
   - **Clear** in the prompt scheduler's `onTurnStarted`, beside the `recordSender` call.
   - **Set** where the harness answers `session/prompt` with a JSON-RPC error: the place that calls `extractTurnError` and `deps.onTurnOutcome`.
   - **Set** on the harness-gone paths that already report an outcome with an error: `onTurnInterrupted`, `onQueueDropped`, and the teardown during an autonomous turn.
   - **Do not set** when the stop reason is `cancelled`, or when a queued prompt is removed.
9. Set the mark for a refused prompt as well.
   A prompt refused for lack of a model provider never becomes a turn: `noModel()` and `providerRemoved` in `packages/agent-runtime/src/modules/acp/services/lease-router.ts`, and `promptScheduler.refuseQueue` in `acp-runtime.ts`.
   Mark the Session failed on these paths when the refused frame is a `session/prompt` of an existing Session.
   A refused `session/new` has no Session to mark.

### The ordering hazard

When a turn ends with a prompt still queued, the scheduler starts the next turn before `acp-runtime.ts` extracts the error of the turn that just ended: `onPromptResponse` calls `onTurnEnded` and then `maybeStartNext`, which calls `onTurnStarted` synchronously (`packages/agent-runtime/src/modules/acp/services/acp-runtime/prompt-scheduler.ts`).
A plain "set failed" after that would mark the new, running turn as failed.

10. Make the set conditional on the turn it belongs to.
    The scheduler's `onPromptResponse` already returns the ended turn's `turnId`; set the mark only when no newer turn has started for that Session since.

### ACP list

11. `toAcpPlatformMeta` in `acp-runtime.ts` does not copy `startedBy` today.
    Do not add the new fields there either: no ACP client reads them.

## Acceptance criteria

- [ ] `sessions.list` returns `failed: true` for a Session whose last turn ended with an error, and `false` or no value otherwise.
- [ ] A turn the user cancelled leaves `failed` unset.
- [ ] A new turn in a failed Session clears `failed` when it starts.
- [ ] A failed turn followed at once by a queued turn leaves the Session **not** failed while the queued turn runs.
- [ ] `sessions.list` returns `lastPrompts` with one entry for each person who sent a prompt, each with the time of their last prompt.
- [ ] A Session that existed before this change, with stored senders, lists its `lastPrompts` without a new prompt.
- [ ] A scheduled or channel Session nobody wrote in lists no `lastPrompts`.
- [ ] Setting or clearing `failed` makes the `sessions.watch` subscription send a notice.

## Smoke test

Run the existing suites:

```sh
mise run //packages/agent-runtime-api:check
mise run //packages/agent-runtime:check
mise run //packages/agent-runtime:test
mise run check:comment-types
```

The ordering hazard is the one behaviour here that no manual step can show reliably.
This is the exception to "no new tests": add one case to `packages/agent-runtime/src/__tests__/unit/prompt-scheduler-turn-hooks.test.ts`, or to the `acp-runtime` turn tests beside it, for a failed turn with a queued prompt behind it.

Then, on the local cluster, after `mise run cluster:build agents` and a restart of one agent:

1. Send a prompt in a chat and read the agent's session list (the browser's network tab shows the `sessions.list` response).
   The Session carries `lastPrompts` with your `sub`.
2. Make a turn fail, for example by picking a model the provider refuses.
   The Session lists `failed: true`.
3. Send another prompt.
   `failed` is gone while the turn runs.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
