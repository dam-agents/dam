## Database Migrations (`packages/db`)

Tables/indexes/enums are **generated** from `schema.ts`; the `usage_*` reporting views are **hand-written** raw SQL (they aren't in `schema.ts`).
Full workflow in [`README.md`](README.md).

- **Table change**: edit `src/schema.ts` → `mise run //packages/db:generate` (writes the `.sql`, `_journal.json` entry, and snapshot — never hand-edit them) → add a top comment explaining *why*.
- **View change**: `mise run //packages/db:new -- <name>` scaffolds the `.sql` + journal entry, then hand-write the `CREATE/DROP VIEW` SQL (dependency order; `--> statement-breakpoint` between statements).
- Never hand-write a table migration: `mise run //packages/db:check:generated` (part of `mise run check`, no database) fails if the snapshot doesn't match `schema.ts`.

Migrations run automatically on api-server startup — no manual migrate step in production.
`0000_squashed_baseline.sql` (tables) and `0001_baseline_views_and_triggers.sql` (views, triggers, functions, and seeds) are the `v0.3.5` baseline that existing deployments skip, so never change their journal `when`.
Commit `_journal.json` alongside the `.sql` file.
