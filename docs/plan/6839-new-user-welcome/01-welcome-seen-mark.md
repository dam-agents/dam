# 01 — The assistant record remembers the welcome

**Part of:** A welcome for new users — see [README](./README.md)

## Context

The welcome opens once per person, and a reload must not bring it back.
So the person's assistant record stores when they closed or finished the welcome, the UI reads it from `assistants.state`, and a new mutation sets it.
The onboarding reset clears it, so a reset replays the welcome.
Current users whose assistant was already used must never see the welcome, so a migration marks them as seen.
This slice implements the contract in the README's "The contract" section; slice 02 calls it.
Apply the `/typescript-engineering` skill.

## Implementation plan

1. **Schema.**
   In `packages/db/src/schema.ts`, add to `dambledoreProvisioned`:
   `welcomedAt: timestamp("welcomed_at", { withTimezone: true })` (nullable, no default).
2. **Migration.**
   Run `mise run //packages/db:generate`.
   It writes the next `packages/db/drizzle/NNNN_*.sql`, its `_journal.json` entry and the snapshot.
   Never hand-edit the journal or the snapshot.
   At the end of the generated `.sql`, add a `--> statement-breakpoint` and then the backfill:
   `UPDATE dambledore_provisioned SET welcomed_at = used_at WHERE used_at IS NOT NULL;`
   `check:generated` compares only the schema snapshot (`packages/db/.mise/tasks/check/generated`), so the added `UPDATE` passes it.
   Put a top comment on the file that says why: a person whose assistant was already used before the welcome existed has passed their first landing, so the welcome must not open for them.
   If a rebase brings a newer migration from `main`, regenerate this one on top; never renumber it by hand.
3. **Repository** (`packages/api-server/src/modules/assistants/infrastructure/assistants-repository.ts`).
   - Select `welcomedAt` in `COLUMNS`, carry it on the row type, and map it to `welcomed: row.welcomedAt !== null` where the row becomes an `AssistantRow`.
   - Add `markWelcomed(owner)`: set `welcomedAt` to `now()` where `owner` matches and `welcomedAt` is null.
     A missing record matches nothing and writes nothing.
   - In `resetUsed(owner)`, also set `welcomedAt: null`.
     `resetOnboarding` always calls `resetUsed`, so every reset clears the mark.
     Do the same in `replaceAgent`, which the reset uses when it makes the assistant again.
4. **Contract** (`packages/api-server-api/src/modules/assistants/types.ts`).
   - Add `welcomed: boolean` to `AssistantState`, with a typed comment (`UNIT_BOUNDARY_DESCRIPTION`) that says what it means: the person closed or finished the welcome since their last onboarding reset.
   - Add `markWelcomed(): Promise<void>` to `AssistantsService`, with a typed comment: it writes the caller's own record only, a second call keeps the first time, and a person with no record gets a no-op.
5. **Service** (`packages/api-server/src/modules/assistants/services/assistants-service.ts`).
   - `state()` returns `welcomed: row.welcomed`.
   - `markWelcomed()` calls `deps.repo.markWelcomed(deps.owner)`.
   - `settle()` builds an `AssistantRow` by hand for a first create (`used: false`, `resetAt: null`, …); give it `welcomed: false`.
6. **Router** (`packages/api-server-api/src/modules/assistants/router.ts`).
   Add `markWelcomed: signedInProcedure.mutation(({ ctx }) => ctx.assistants.markWelcomed())`, beside `resetOnboarding`.
7. **Make the build green.**
   The new required fields break every place that builds an `AssistantState` or an `AssistantRow` by hand, mostly test fixtures in `packages/ui/src/__tests__/unit/` (for example `assistant-state.test.ts`) and `packages/api-server/src/__tests__/`.
   Add `welcomed` there with the value each case needs.
   `packages/api-server/src/__tests__/helpers/assistant-world.ts` implements `AssistantsRepository` in memory: give it `markWelcomed`, and make its `resetUsed` clear the mark, as the real repository does.
   Add no new test.
8. **Docs.**
   In [`docs/architecture/assistant.md`](../../architecture/assistant.md), section "Provisioning", the paragraph about the per-owner record: add one sentence that the record also says whether the person has seen the welcome.
   Slice 02 adds the section about the welcome itself.

## Acceptance criteria

- [ ] `mise run //packages/db:check:generated` passes, and the new migration ends with the backfill `UPDATE` and starts with a comment that says why.
- [ ] `assistants.state` returns `welcomed: false` for a record with no `welcomed_at`, and `true` after `assistants.markWelcomed`.
- [ ] A second `assistants.markWelcomed` keeps the first `welcomed_at`.
- [ ] `assistants.resetOnboarding` makes `assistants.state` return `welcomed: false` again.
- [ ] After the migration, a record whose `used_at` was set has `welcomed_at` equal to it; a record with `used_at` null keeps `welcomed_at` null.
- [ ] `mise run check` and `mise run test` pass.
- [ ] `mise run check:comment-types` passes.

## Smoke test

1. Run `mise run check` and `mise run test`.
2. Mint a token for the local `dev` user with Keycloak's password grant (`platform-ui` client).
   Before the deploy, call `GET http://localhost:4444/api/trpc/assistants.state` with `Authorization: Bearer <token>` and note `used`.
3. Deploy the api-server to the local cluster (`cluster-ops` skill), so the migration runs at start.
4. Call the api-server with `curl`:
   - `GET` `assistants.state` → `welcomed` equals the `used` you noted (`dev` is often reset, so either value is possible; the backfill marks only a used assistant).
   - `POST http://localhost:4444/api/trpc/assistants.resetOnboarding` → then `assistants.state` → `welcomed: false`.
   - `POST http://localhost:4444/api/trpc/assistants.markWelcomed` → then `assistants.state` → `welcomed: true`.
   - `POST` `assistants.markWelcomed` once more → `welcomed` stays `true`.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
