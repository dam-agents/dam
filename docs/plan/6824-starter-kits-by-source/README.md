# Starter kits by source

> Working plan — temporary, committed on the feature branch.
> Deleted once the feature ships.

**Issue:** https://github.com/dam-agents/dam/issues/6824

## Goal

A user browses the team's kits and the community's kits on two separate tabs.
Each card shows only the connections that the user must set up.
A banner at the top shows a few recommended kits, one at a time, so a new user knows where to start.
The list shows only real starter kits: the Generalist card goes away, because Home and the left bar already create a general agent.

## Approach

The Starter kits page (`/starter-kits`) and the "Browse starter kits" dialog render the same component, `StarterKitCatalog` in `packages/ui/src/modules/starter-kits/components/browse-kits-modal.tsx`.
Every change in this plan goes into that shared component, so the page and the dialog change together.
Most entry points open the dialog, not the page: Home, the sidebar **+** menu, the command palette and Getting started.

Read [`docs/architecture/starter-kits.md`](../../architecture/starter-kits.md) before you start.
The **Kit Publisher** decides the tab.
The catalog entry names the publisher: a kit with `publisher.kind === "team"`, or with no publisher at all, is a team kit.
A kit with `publisher.kind === "user"` is a community kit.
The UI already receives `publisher` on every `StarterKitView`, so slices 01–03 need no server change.

Slice 04 adds one install setting, the list of featured kits.
It flows the same way as the catalogs: Helm value → api-server env → api-server config → a tRPC query → a UI hook.

### Figma

The design is the section **Starter kits by source** in the DAM-JAM file: https://www.figma.com/design/93lUWAALRL6P1oqt79jciK/DAM-JAM?node-id=5001-1055.
Take sizes, spacing and type from the Figma nodes with the Figma tools (`get_design_context`), never from a screenshot.

| Node                                       | What it shows                                                                             | Slice      |
| ------------------------------------------ | ----------------------------------------------------------------------------------------- | ---------- |
| `5001:1056`                                | The team tab: search row, banner, tabs, category headings, cards                          | 02, 03, 04 |
| `5046:1231`                                | The Community tab with 5 kits                                                             | 02, 03     |
| `5002:1267`, `5002:1362`, `5002:1440`      | Search: counts per tab, no banner, "No DAM team kits match …" with **See 1 in Community** | 02, 04     |
| `5005:1912`                                | Search finds nothing on either tab                                                        | 02         |
| `5005:1846`                                | No community kits yet                                                                     | 02         |
| `5477:1723`, `5259:1244`, `5259:1502`      | The author on a community card, and the link to their page                                | 03         |
| `5480:1318` (banner), `5482:1318` (shapes) | The featured banner                                                                       | 04         |
| `5006:1942`                                | Why the structure changes (the Generalist leaves)                                         | 01         |

The frames for the import flow (`5003:1444`–`5003:1896`) match the current code; nothing there changes.
The kit page (`5003:1309`) and "Agent settings shows the kit it came from" (`5262:1250`) are out of scope.

### Parts with no Figma frame

Every frame is the 1440 px page in the light theme.
These parts have no frame, so we build them from the page's parts and show them to the designer as screenshots in the PR:

- **The "Browse starter kits" dialog.**
  It is 860 px wide (812 px of content) and 85 % of the window high.
  It gets the same tabs, headings, cards and banner as the page.
  In a 900 px window the banner pushes the first card down to about 520 px, so only one row of cards fits.
  The designer can ask for a smaller banner there after the screenshots.
- **Narrow screens.** The banner hides its art; the cards stack in one column.
- **Dark theme.** The banner uses the theme's surface, border and primary-button tokens.
- **Banner edge cases.** With one featured kit there are no dots; long text is cut to 2 lines.
- **"No community kits match "q"" with See N in {brand} team.** It mirrors frame `5002:1440`.
- **A community author with no page.** The name shows as plain text, with no link.

### Departures from the issue and from Figma

- **One tag for "one of these" connections.**
  Figma is not consistent: Personal Assistant shows Slack and Telegram as two tags, but the kit needs only one of them.
  Code Reviewer and Workstream Assistant accept GitHub or GitHub Enterprise, but show only "GitHub".
  A card shows one tag per required connection, with the text "Slack or Telegram", "GitHub or GitHub Enterprise".
- **The author's link shows the `Launch` icon.**
  A link that opens a new tab carries it ([icons and tooltips](../../guidelines/code/icons-and-tooltips.md)); Figma does not show it.
- **The author sits below the description.**
  Frame `5046:1231` puts it above; three frames put it below.
- **The team's kits lose their byline on the card.**
  The tab now says who publishes the kit, so the "By {brand}" byline on a team card goes away; the kit page keeps it.
  This reverses the tile byline that #6315 shipped.
- **The banner shows on both tabs and in the dialog.**
  The issue asks only for the page; the open question asked about the tabs.
  The dialog is where most new users browse kits.
- **The issue's card bullet omits the author.**
  Figma shows the author on community cards, so the card keeps it.

### Mock data in the design (not a defect)

- The banner shows Personal Assistant, but the issue features LLM Wiki, Workstream Assistant and Code Guardian.
- The tab counts (19, 1, 6) do not match the kits in the frames.
- "Code Guardian" in the issue is the kit `code-guardian`; its name in the catalog is "Code Reviewer".
- LLM Wiki has no tagline, so its banner text is its description.

### Out of scope

- The initials avatar in the kit page's header (`5003:1309`).
- "Agent settings shows the kit it came from" (`5262:1250`).
- The kit page still opens over Home; its in-app **Back** opens the dialog.

## Sub-issues

| #   | Title                                                                | Scope                                                                      | Depends on |
| --- | -------------------------------------------------------------------- | -------------------------------------------------------------------------- | ---------- |
| 01  | [Remove the Generalist from the kit list](./01-remove-generalist.md) | UI card, e2e step and drivers, QA profile                                  | —          |
| 02  | [Source tabs and category headings](./02-source-tabs.md)             | Tabs with counts, headings, search per tab, empty states, tab in the store | 01         |
| 03  | [Simple kit cards](./03-simple-cards.md)                             | Required connection tags, author on community cards, profiles, glossary    | 02         |
| 04  | [Featured kits banner](./04-featured-banner.md)                      | Helm value to tRPC query, banner on both tabs and in the dialog, docs      | 02         |

```mermaid
graph LR
  01 --> 02
  02 --> 03
  02 --> 04
```

## Conventions & glossary

- **Team kit** — a kit whose Kit Publisher is the platform team (`publisher.kind === "team"`, or no publisher).
- **Community kit** — a kit whose Kit Publisher is a named user (`publisher.kind === "user"`).
- **Featured kit** — a kit the install recommends in the banner, addressed `<catalog>/<kit>`.
- **Required connection** — a connection requirement with `required: true` that is not a model provider (`connectionRequirements` in `packages/ui/src/modules/starter-kits/lib/setup.ts`).
- Never hardcode the brand: the tab label is `` `${getBrand().name} team` `` from `packages/ui/src/brand.ts`.
- Apply `/react-ui-engineering` to every UI change and `/typescript-engineering` to the api-server and contract changes.
- Follow [`docs/guidelines/comment-guidelines.md`](../../guidelines/comment-guidelines.md) and run `mise run check:comment-types` after code changes.
- Do not write new tests.
  Fix or delete the existing tests that the change breaks or makes pointless.

## Whole-feature smoke test

Run on the local cluster (`cluster-ops` skill) with the curated catalog loaded.

1. Open `/starter-kits`.
   The banner shows LLM Wiki first, with 3 dots.
   The tabs read "{brand} team N" and "Community M".
   No Generalist card shows.
2. Click the second dot; the banner shows Workstream Assistant.
   Click **See details**; the kit page opens.
3. Go back; the same tab is still selected.
4. Type `factory` in the search.
   The banner hides, the counts change to matches, and the team tab says "No {brand} team kits match "factory"" with **See 1 in Community**.
   Click it; the Community tab shows Software Factory.
5. On a community card, the author shows below the description with initials; the name opens the author's GitHub page in a new tab.
   A click elsewhere on the card opens the kit page.
6. On the team tab, Code Reviewer shows one tag, "GitHub or GitHub Enterprise", and no category tag.
7. From Home, open **Browse starter kits**.
   The dialog shows the same tabs, cards and banner; **See details** closes the dialog and opens the kit.
8. Create a general agent from the sidebar **+** → **General agent**; it still works.
9. Repeat steps 1 and 7 in the dark theme and at 375 px width.
   Take screenshots of the dialog, the narrow page and the dark theme for the PR.

## Delivery

Each sub-issue is one atomic commit.
The whole feature lands as a single PR for https://github.com/dam-agents/dam/issues/6824.
