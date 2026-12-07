# 03 — The attention record carries failed and the owner's last prompt time

**Depends on:** 01-runtime-failed-and-last-prompts
**Part of:** the left nav tree — see [README](./README.md)

## Context

The tree must not wake a sleeping agent, so it reads the attention record.
This slice copies the two new facts from the runtime's session list into the record, and adds the one read the tree needs: for each owned agent, the three recent rows and the counts behind "N more".

## Implementation plan

Apply the `/typescript-engineering` skill.
Read [home-feed](../../architecture/home-feed.md) first, above all "The attention record" and "The producer".

### Table

1. In `packages/db/src/schema.ts`, add two columns to `attentionRecords`:
   - `failed`: boolean, not null, default false;
   - `promptedAt`: timestamptz, nullable.
2. Add an index for the tree read on `(ownerSub, agentId, promptedAt)`.
3. Generate the migration: `mise run //packages/db:generate -- --name attention_failed_prompted`.
   Never edit the generated files by hand, except the comment at the top of the `.sql` that says why ([`packages/db/AGENTS.md`](../../../packages/db/AGENTS.md)).

### The record

Follow `working` through every place it is touched; each one needs the two new fields.

4. `packages/api-server/src/modules/attention/domain/types.ts`: add `failed` and `promptedAt` to `AttentionRecordRow`, and compare both in `sameRecord`.
   A missed comparison means the watcher skips the write and the tree never updates.
5. `packages/api-server/src/modules/attention/services/session-watcher.ts`, `toRow`:
   - `failed: session.failed ?? false`;
   - `promptedAt`: the `at` of the entry in `session.lastPrompts` whose `sub` is the row's `ownerSub`, else null.
6. `packages/api-server/src/modules/attention/infrastructure/attention-repository.ts`: `toRecord`, and `upsertRecord` in both its `.values` and its `onConflictDoUpdate` set.
7. `packages/api-server/src/modules/attention/services/attention-service.ts`, `toItem`: map both to the contract.
8. `packages/api-server-api/src/modules/attention/types.ts`: add `failed` and `promptedAt` to `AttentionItem`, as the README pins them.
9. `packages/ui/src/modules/sessions/api/queries.ts` builds an `AttentionItem` from a runtime session in `attentionItemOfSession`, and the reverse in `provisionalSessionView`.
   Fill the new fields there so the UI package still compiles; the owner's time comes from `lastPrompts` and the current user's `sub`.
10. Fix the test fixtures that build a row or an item by hand: `attention-feed-page.test.ts`, `attention-sessions-for-agent.test.ts`, `attention-security-check.test.ts` and `attention-watcher.test.ts` under `packages/api-server/src/__tests__/unit/`.

### The tree read

11. Contract: add `AttentionTreeCounts`, `AttentionTreeAgent` and `treeForOwner` to `packages/api-server-api/src/modules/attention/types.ts`, and a `treeForOwner` query to `packages/api-server-api/src/modules/attention/router.ts`.
    Give it the same procedure as `listForOwner`: the owner's own rows only, with no editor path.
12. Repository: one method that returns, for one owner, the rows the service needs.
    Keep the SQL in the infrastructure layer.
13. Service, `treeForOwner` in `attention-service.ts`.
    For each agent the owner owns:
    - **recent**: the rows with a `promptedAt`, not pinned by the owner, newest `promptedAt` first, at most three;
    - **more.total**: the agent's other rows that are not pinned;
    - **more.unread**: of those, the rows that are unread and have a `promptedAt`;
    - **more.failed**: of those, the rows that are failed, have a `promptedAt`, and whose activity is newer than `seenAt`;
    - **more.working**: of those, the rows that are working, of any type.
      Unread uses the existing rule, `isUnseenActivity` from `agent-runtime-api`.
      Put the rules in a pure domain function, so the counts are one place to read.
14. Pins belong to another module.
    Do not import the session-pins repository into the attention module.
    Give the attention service a port, such as `pinnedKeysOf(owner)`, and wire it where services are composed for a user, `packages/api-server/src/apps/api-server/trpc/context.ts`, from the session-pins module.
    `bootstrap.ts` already wires pinned keys into the record's retention the same way.
15. An agent with no rows still appears in the result, with an empty `recent` and zero counts, so the UI can draw every group from one answer.

### Limits to keep

- The record is still a notification ledger: the Agent decides which Sessions exist.
  `total` counts what the record holds, which is the last 90 days.
- The tree read is computed on every call, like the bell's cards, and writes nothing.

## Acceptance criteria

- [ ] The migration adds both columns and the index, and `mise run //packages/db:check` passes.
- [ ] After a turn fails, the Session's row in `attention.listForOwner` has `failed: true`; after the next turn starts it has `false`.
- [ ] After the owner sends a prompt, the row's `promptedAt` is the time of that prompt.
- [ ] A prompt an Agent Editor sends in the owner's agent does not change the owner's `promptedAt`.
- [ ] `attention.treeForOwner` returns one entry for each owned agent, also for an agent with no rows.
- [ ] `recent` never holds a pinned Session, never more than three rows, and never a row with no `promptedAt`.
- [ ] A scheduled run nobody replied to adds to `more.total` and never to `more.unread` or `more.failed`.
- [ ] A failed row the owner has opened since it failed does not add to `more.failed`.
- [ ] `treeForOwner` makes no call to any agent.

## Smoke test

```sh
mise run //packages/db:check
mise run //packages/api-server-api:check
mise run //packages/api-server:check
mise run //packages/api-server:test
mise run //packages/ui:check
mise run check:comment-types
```

The count rules are a pure function with several edges and no screen yet to check them on.
This is the exception to "no new tests": add one unit test for that domain function under `packages/api-server/src/__tests__/unit/`.

Then, on the local cluster, after `mise run cluster:build` for the api-server and the agents:

1. Send prompts in four chats of one agent.
2. Call `attention.treeForOwner` from the browser console or the network tab.
   The agent's `recent` holds the three newest chats, and `more.total` counts the fourth.
3. Pin one of the three.
   It leaves `recent`, and the fourth chat takes its place.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
