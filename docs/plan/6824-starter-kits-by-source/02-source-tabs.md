# 02 — Source tabs and category headings

**Depends on:** 01-remove-generalist
**Part of:** Starter kits by source — see [README](./README.md)

## Context

Team kits and community kits show in one list today, filtered by category pills.
This slice splits them into two tabs, "{brand} team" and "Community", each with a count, and shows each tab's kits under category headings.
Search stays on the selected tab and shows the match count of each tab.
Figma: `5001:1056`, `5046:1231`, `5002:1267`, `5002:1362`, `5002:1440`, `5005:1912`, `5005:1846`.

## Implementation plan

Apply `/react-ui-engineering`.

1. **The source of a kit.**
   In `packages/ui/src/modules/starter-kits/lib/catalog-cards.ts`, add a function that returns `"team"` or `"community"` for a `StarterKitView`.
   Use an exhaustive `match` (ts-pattern) on `publisher.kind`; a kit with no `publisher` is `"team"`.
2. **The selected tab.**
   Add `kitSource: "team" | "community"` (start value `"team"`) and its setter to the navigation slice in `packages/ui/src/modules/platform/store/navigation.ts`, next to `kitBrowserOpen`.
   The store, not the URL, keeps the tab: the kit page's in-app **Back** opens the dialog, which has no URL, and the tab must stay the same there.
   Add the field to the store mocks of the unit tests that render the catalog (for example `kit-link-import.test.ts`).
3. **The filter hook.**
   Change `useKitFilter` in `components/kit-browser.tsx`: drop the category filter, keep the query, and return the matched kits of each source and their counts.
   `matchesSearch` also matches the kit's `tagline`.
4. **The tabs.**
   Replace the pill `Tabs` in `KitFilterBar` with `Tabs` `variant="underline"` (`packages/ui/src/components/ui/tabs.tsx`), below the search row, as Figma shows.
   Labels: `` `${getBrand().name} team` `` and "Community", each with its count in the `label`, styled as in `5001:1056` (do not use `trailing`, which stretches the tab).
   Give each tab a `panelId` and render the list in an element with `role="tabpanel"` and that id.
   Keep the search input, its clear button and the "Import from link" slot as they are.
5. **Category headings.**
   In `StarterKitCatalog` (`components/browse-kits-modal.tsx`), group the selected tab's kits with `categoriesPresent` and `sortKits`.
   Above each group, render the uppercase category label, the group's count and a rule, as in `5001:1056`.
   Keep the card grid.
6. **Empty states.**
   - The selected tab has no matches and the other tab has N: a heading "No {brand} team kits match "q"" (or "No community kits match "q"") and an outline button **See N in Community** (or **See N in {brand} team**) that selects the other tab (`5002:1440`).
   - Neither tab has a match: the heading "No starter kits match "q"", with no button (`5005:1912`).
     This replaces today's "Show all" state.
   - The Community tab has no kits at all and there is no query (`5005:1846`): the heading "No community kits yet" and, below it, "Kits other users publish show up here."
7. **Docs and profiles.**
   - `.quality-inspector/qi-profile-dam/SKILL.md` line 61–62 (Starter kit): say that the page and the dialog split kits into the two tabs.
   - `.design-desk/dam/PROFILE.md` line 28 (Starter kits): say the two tabs.
   - `docs/architecture/starter-kits.md`, Catalogs section: one sentence that the Kit Publisher decides the tab a kit shows on.

## Acceptance criteria

- [ ] The page and the dialog show two tabs, "{brand} team N" and "Community M", and no category pills.
- [ ] A kit with `publisher.kind === "user"` is only on Community; every other kit is only on the team tab.
- [ ] Each tab lists its kits under category headings with counts, in `CATEGORY_ORDER`.
- [ ] While the user types, the counts show the matches of each tab, and the selected tab stays the same.
- [ ] The three empty states show the copy above, and **See N in …** selects the other tab.
- [ ] Open a kit from the Community tab, then click the kit page's **Back**: the dialog opens on the Community tab.
- [ ] The tabs work with the keyboard (arrow keys move between tabs) and the panel has `role="tabpanel"`.
- [ ] No string in the UI hardcodes the brand.
- [ ] `mise run check` and `mise run //packages/ui:test` pass.

## Smoke test

Run `mise run //packages/ui:test` and `mise run check`.
On the local cluster with the curated catalog: open `/starter-kits`, switch tabs, and search for `factory`, `review` and `expense report`; compare with frames `5002:1267`, `5002:1362`, `5002:1440` and `5005:1912`.
Open the dialog from Home and repeat one search.
