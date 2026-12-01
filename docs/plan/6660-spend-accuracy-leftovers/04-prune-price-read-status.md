# 04 — Prune price-read status of deleted Connections

**Part of:** Leftover spend accuracy work after live IBM LiteLLM prices — see [README](./README.md)

## Context

The price reader keeps one `provider_price_reads` row per IBM LiteLLM Connection: when its price list was last read, the last refusal and how many models it priced.
The row stays after the Connection is deleted.
This slice makes the hourly read delete the rows of Connections it no longer lists, which also removes the rows that earlier deletions left (D7).
Nothing reads the table, so the prune needs no guard against a single read that writes a row during the hourly run: such a row comes back on the next read.

## Implementation plan

Apply `/typescript-engineering`.

1. Add a method to `ProviderPriceStore` in `packages/api-server/src/modules/spend/infrastructure/provider-prices.ts` that deletes a provider's status rows except those of the given Connection ids (Drizzle `notInArray`, exported from `db`).
   With an empty list, Drizzle renders `notInArray` as `true`, so all the provider's rows go; that is right when the provider has no Connection left.
2. In `readAll` (`spend/services/price-reader.ts`), call it right after the reads, with the ids that `deps.connections.list(provider)` returned, before the early return for an empty price list.
   A failed listing throws before that point, so it deletes nothing.
3. Update `docs/architecture/spend-limits.md` (Prices: "A refusal or an error removes no price: it only writes the Connection's status row …"): the hourly read deletes the status rows of Connections it no longer lists.
   Check that `docs/architecture/persistence.md`, which describes `provider_price_reads`, still reads true.

## Acceptance criteria

- [ ] After an hourly read, `provider_price_reads` has no row for a Connection that the read did not list.
- [ ] The rows of listed Connections stay, also a refused one.
- [ ] A failed Connection listing deletes nothing (code reading: the listing throws before the prune).
- [ ] `mise run //packages/api-server:test` and `mise run check` pass.

## Smoke test

1. Run `mise run //packages/api-server:test`.
2. On the local cluster ([`cluster-ops`](../../../.agents/skills/cluster-ops/SKILL.md)) with an IBM LiteLLM Connection, insert a `provider_price_reads` row for the provider `ibm-litellm` and a Connection id that does not exist.
3. Wait for the next hourly read; it is a BullMQ schedule, so this can take up to an hour, and a restart does not start it.
   The api-server logs `spend.prices_read` for each Connection.
   The inserted row is gone, and the real Connection's row is still there with a new `last_ok_at`.

The implementing agent runs these steps, then prints a short manual guide so the user can repeat steps 2 and 3 by hand.
