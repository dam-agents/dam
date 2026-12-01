# 05 — Spend for a platform search

**Depends on:** 03-web-search-tool
**Part of:** Platform web search — see [README](./README.md)

## Context

The search key is shared by the whole install and has no quota.
So that the owner and the operator can see what the searches cost, each platform search becomes one entry in the spend ledger at the install's price per search.

The ledger's intake (`SpendIngest.record`) is built for model calls: a `CallRecord` has a dialect, a model and token usage, the price comes from a provider-and-model row, and a record with only web searches counts as "no usage".
A platform search therefore gets its own small intake method instead of a made-up model call.

## Implementation plan

Apply `/typescript-engineering`.
Read [`docs/architecture/spend-limits.md`](../../architecture/spend-limits.md) and `modules/spend/services/spend-ingest.ts` (lines 91–144 and 354–430) first.

1. **The price.**
   - Read the price of one basic search from Tavily's pricing page (https://tavily.com/pricing or the page it now lives on).
     Do not take it from memory; put the page and the date into the Helm comment.
   - `helm/values.yaml`: `apiServer.webSearch.pricePerSearch`, in dollars, default the list price, with a comment that the operator sets their contract price here and that `0` records searches at no cost.
   - `helm/templates/apiserver/app.yaml`: env `WEB_SEARCH_PRICE_PER_SEARCH` beside `SPEND_PRICE_OVERRIDES` (line 599), a plain value (a price is not a secret).
   - `packages/api-server/src/config.ts`: `webSearchPricePerSearch`, parsed with the `dollarsSchema` the price overrides use (line 212), default the same list price.
     One constant for the default; Helm's default and the config default must agree, and the render check or a comment ties them.

2. **The intake.**
   In `modules/spend/services/spend-ingest.ts`, add to `SpendIngest`:

   ```ts
   recordPlatformSearch(search: {
     searchId: string; agentId: string; payer: string;
     sessionId: string | null; at: Date;
   }): Promise<void>;
   ```

   - Build the `SpendRow` directly: `connectionId: PLATFORM_SEARCH_CONNECTION` (a new constant `"platform-search"` beside `UNKNOWN_CONNECTION` in `domain/ledger.ts:69`), `webSearches: 1`, every token amount 0, `costMicros` = the configured price in micros (use the `micros()` helper of `infrastructure/operator-prices.ts`), no model.
   - Write it through the same `settle` path that books a model call (ledger add, day count, the `spend_calls` row), so limits, alerts and the daily rollup see it.
     If `settle` needs fields a search does not have (dialect, model, provider list), make them nullable there only where the schema allows; check the `spend_calls` columns in `packages/db/src/schema.ts` (line 1941) before changing a type, and prefer no migration.
     If a column forces a value, stop and tell the user what the options are.
   - Resolve the owner as `record` does (lines 229–232); with no owner, log `spend.record_without_owner` and return.
   - The payer is the agent's owner; a sub-agent's search is paid as its model calls are (follow how `record` gets `payer`).

3. **Where a `platform-search` connection id shows up.**
   Search the spend read side (`infrastructure/spend-ledger.ts`, `packages/api-server-api/src/modules/spend/types.ts`, `packages/ui/src/modules/spend/components/`) for how `"unknown"` is labeled, and give `platform-search` a label ("Web search") in the same place.
   No new spend UI beyond that label.

4. **The hook.**
   Wire `recordSearch` of slice 03's `createPlatformSearch` in `bootstrap.ts` to `spend.ingest.recordPlatformSearch`.
   Call it only after the provider answered with results (also an empty list): a refused, waiting or failed search costs nothing.
   A failed write is logged (`web_search.spend_failed`) and does not fail the tool call.

5. **Limits.**
   A platform search is recorded, not checked: an owner who is over a spend limit can still search.
   This is the decision "no quota; record only"; state it in the docs slice.

**Exception to "no new tests":** add a unit test for `recordPlatformSearch` (one search → one ledger row with `webSearches: 1`, the configured cost, the `platform-search` connection; no owner → no row), in the style of the existing `spend-*.test.ts` files.
No test drives `createSpendIngest` directly today, so build the smallest set of fakes it needs.

## Acceptance criteria

- [ ] One answered search adds exactly one entry: one web search, the configured price, connection `platform-search`.
- [ ] A refused, waiting or failed search adds nothing.
- [ ] `pricePerSearch: 0` records the search with cost 0.
- [ ] The daily rollup's `web_searches` and the owner's cost include platform searches.
- [ ] No database migration, or the user approved one.
- [ ] A spend write failure does not change the tool's result.

## Smoke test

```sh
mise run //helm:check:render
mise run //packages/api-server:check
mise run //packages/api-server:test
mise run //packages/ui:check
mise run check:comment-types
```

Manual, on the local cluster with the user's agreement: run two approved searches, then open the owner's spend and see two web searches at the configured price.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
