# 04 — Featured kits banner

**Depends on:** 02-source-tabs
**Part of:** Starter kits by source — see [README](./README.md)

## Context

A new user sees a long list and no hint where to start.
This slice adds a banner above the tabs that shows the kits the install recommends, one at a time, with **See details** and dots to move between them.
The install decides which kits are featured, so the list is a Helm value that reaches the UI through the api-server.
The banner shows on both tabs and in the dialog; it hides while the user searches.
Figma: banner `5480:1318`, shapes `5482:1318`, in frame `5001:1056`; search frames `5002:1267`–`5002:1440` show it hidden.

## The contract

```ts
// starterKits.featured — a query, no input, permission platform:read
type FeaturedKits = { catalog: string; id: string }[]; // in display order
```

## Implementation plan

Apply `/typescript-engineering` to steps 1–3 and `/react-ui-engineering` to steps 4–7.

1. **Helm.**
   In `helm/values.yaml`, add `starterKits.featured`, a list of `<catalog>/<kit>` addresses, with the default `[curated/llm-wiki, curated/workstream-assistant, curated/code-guardian]` and a short comment beside the catalogs' one.
   In `helm/templates/apiserver/app.yaml`, render it as `STARTER_KITS_FEATURED` (JSON, as `STARTER_KITS_CATALOGS` is), only when the list is not empty.
2. **api-server config.**
   In `packages/api-server/src/config.ts`, read `STARTER_KITS_FEATURED` next to `starterKitsCatalogs`.
   Parse it at boot in the starter-kits module, next to `parseCatalogSeeds` (`infrastructure/catalog-seeds.ts`): each entry must be `<catalog>/<kit>`, with both parts not empty.
   A malformed entry stops the boot with an error that names it, as a bad catalog seed does.
   An entry that names a catalog the install does not have is skipped, with one warning log line at boot that names it.
   The chart's default names `curated`, so an install that renames or removes that catalog must still start.
   A kit that the catalog does not have is not an error either: the catalog can change after boot.
3. **tRPC.**
   Add `featured` to the starter-kits service (`services/starter-kits-service.ts`), wired in `packages/api-server/src/bootstrap.ts`, and to `starterKitsRouter` in `packages/api-server-api/src/modules/starter-kits/router.ts` with `onAgents({ permission: "platform:read" })`, as `list` is.
   Put the output type in `packages/api-server-api/src/modules/starter-kits/types.ts`.
4. **UI hook.**
   Add `useFeaturedKits()` to `packages/ui/src/modules/starter-kits/api/queries.ts` with `staleTime: Infinity`, as `useLinks` does.
   Resolve each address against `useStarterKits()` by `catalog` and `id`, keep the order, and skip an address that no kit matches.
   Add the hook to the queries mock in `packages/ui/src/__tests__/unit/kit-link-import.test.ts`.
5. **The art.**
   `packages/ui` cannot import `packages/keycloak-theme`.
   Copy the five shapes that `5482:1318` uses from `PIECES` and the colours in `packages/keycloak-theme/src/login/components/hero-bg-shapes.tsx` into a new component in `packages/ui/src/modules/starter-kits/components/`.
   The art is decoration: `aria-hidden`, no text, no focus.
   Hide it on narrow screens.
6. **The banner.**
   A new component in `packages/ui/src/modules/starter-kits/components/`, rendered by `StarterKitCatalog` between the search row and the tabs.
   Take sizes, colours, type and spacing from `5480:1318`; for the dark theme, use the theme's surface, border and primary-button tokens.
   - A region labelled "Featured kits", with the eyebrow "FEATURED KITS".
   - The title is the kit's `name`; the text is `tagline ?? description`, cut to 2 lines.
   - **See details** calls the catalog's `onOpenKit` (the dialog closes) and then `navigateToStarterKit(catalog, id)`, as a card click does.
   - One dot button per kit, only when there are 2 or more.
     Each dot has the accessible name "Show {kit name}", `aria-current` on the shown kit, and a hit area of at least 24 × 24 px.
     A dot shows its kit; the banner never moves on by itself.
   - No banner when no featured kit resolves.
   - No banner while the trimmed query is not empty.
   - The banner keeps no space while the kits load.
7. **Docs and profiles.**
   - `docs/architecture/starter-kits.md`, Catalogs section: one sentence that the install names its featured kits, by address, in `starterKits.featured`, and that a missing kit is skipped.
   - `.design-desk/dam/PROFILE.md` line 28: add the featured banner to the Starter kits line.
   - `.quality-inspector/qi-profile-dam/SKILL.md` (Starter kit): add that the banner shows the install's featured kits and hides during search.

## Acceptance criteria

- [ ] With the default values, the banner shows LLM Wiki, Workstream Assistant and Code Reviewer, in that order.
- [ ] `starterKits.featured: [curated/no-such-kit, curated/llm-wiki]` shows one kit and no dots.
- [ ] `starterKits.featured: [llm-wiki]` stops the api-server at boot with an error that names the entry.
- [ ] `starterKits.featured: [nowhere/llm-wiki]` starts the api-server, logs one warning that names the entry, and shows no banner.
- [ ] `starterKits.featured: []` renders no env and no banner.
- [ ] The banner shows on both tabs and in the dialog, and hides while the search has text.
- [ ] **See details** in the dialog closes the dialog and opens the kit page.
- [ ] The dots have names, `aria-current` and 24 × 24 px hit areas; the art is hidden from screen readers.
- [ ] The banner reads well in the dark theme and at 375 px width.
- [ ] `mise run check` and `mise run //packages/ui:test` pass.

## Smoke test

Run `mise run check` and `mise run //packages/ui:test`.
Render the chart with `mise run cluster:install` (see `cluster-ops`) and confirm that the api-server pod has the env name `STARTER_KITS_FEATURED` (read only the env names).
Call the query as the dev user: `starterKits.featured` returns the three addresses in order.
By hand: compare the page with `5001:1056`, click each dot and **See details**, type in the search, open the dialog from Home, and switch to the dark theme and a 375 px window.
Take the screenshots that the README asks for.
