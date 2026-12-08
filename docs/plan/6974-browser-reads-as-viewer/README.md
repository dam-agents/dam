# The agent's browser reads as a viewer for what the agent runs

> Working plan — temporary, committed on the feature branch.
> Deleted once the feature ships.

**Issue:** https://github.com/dam-agents/dam/issues/6974

## Goal

The browser panel shipped without a design pass, and a design review found it confusing.
After this feature a person meets the agent's browser only when it has something to show, and recognises it as a view of what the agent runs:

- A page the agent opens shows in the chat as a **Browser Card** — the page's address, "Browser" under it — that opens the panel on it.
- The agent menu lists **Browser** only while the agent's browser has a page open, from any chat of that agent.
- The panel takes the design's layout: a tab bar that is always there, a plain address row, a sign-in note that points to where sign-ins are cleared, and waiting states that do not look like failures.

## Source of truth

The Figma section **Browser** (`DAM-JAM`, node `4755:6001`, linked from the issue's first comment) wins wherever it and the issue's text differ; the issue's own screenshots are not used.
What the Figma does not draw comes from the decisions below.

Decisions taken while the plan was discussed (the operator, and the issue's author on the issue):

1. The panel stays **per agent**: one browser, one set of tabs, the same in every chat of the agent (author, 2026-12-07).
2. The agent menu lists Browser **whenever the agent's browser has a page open**, from any chat, and hides it when nothing is open (author).
3. **A page is open** when a tab of the panel's browser has an address that is not blank — `about:blank` or one of Chromium's new-tab pages.
   An error page counts.
   A running Chromium with only blank tabs does not, and neither does a server that no tab shows.
4. The command palette's **toggle browser** (⌘K / Ctrl+K) stays available whatever is open: it is the way in on a fresh browser, for example to sign in ahead of time.
5. A Browser Card is **unavailable** only where the chat knows it up front: the agent does not offer the browser (`requireConnectionAddress` off) — "The browser isn't offered on this agent."
   — or the agent is disabled — "The agent is disabled.".
   An image with no browser display is told by the panel after the click, as today.
6. A card is **selected** (dark border) while the panel is open and its address is the panel's front tab's.
   Kept only if it stays a few lines; dropped otherwise.
7. The sign-in note takes the Figma's text: "Sign-ins made here are stored in this agent, and the agent can use them.
   Clear them any time from the Agent Settings", with **Agent Settings** a link to the agent's settings on their Browser section.
   Who pressed Got it does not see it again.
8. The panel's ⋯ and the card's ⋮ both hold **Restart browser** and **Clear browser data**, the latter after today's confirmation.
9. Clicking a card works as today: it opens the panel and loads the card's address in the front tab; a fresh link still opens the panel by itself, once.
10. Waiting states — starting, retrying, reconnecting — show a spinner and neutral text and keep their button; red only for final states (no browser display in the image, browser not offered).

## Approach

The feature lives in the browser panel's stack ([`docs/architecture/browser-panel.md`](../../architecture/browser-panel.md)) and the chat view ([`docs/architecture/chat-view.md`](../../architecture/chat-view.md)).

- **Runtime (slice 01).** Today the runtime follows the browser only while a panel watches (`browser.watch`), and that watch launches Chromium (`agent-browser get url`).
  Asking it "is a page open?"
  would start the browser for every open chat.
  Slice 01 adds a read that never launches: it finds the running Chromium through the files `platform-browser` keeps beside the profile, asks its DevTools endpoint for its tab list, and reports whether any `page` target has an address that is not blank.
  It holds nothing: it is not a viewer, keeps neither the browser nor the agent awake.
- **UI.** The agent menu (slice 02) follows that answer.
  The card (slice 03) replaces the `Open …` chip the markdown renderer draws for a `platform://browser` link.
  The panel (slice 04) is restyled in place; its control hook and the runtime's procedures do not change.
- **Older runtimes.** An agent whose runtime lacks the new procedure keeps listing Browser always, as today.

### Contract (pinned; slice 01 implements it, slice 02 consumes it)

In `packages/agent-runtime-api/src/modules/browser/`:

```ts
// schemas.ts
export const browserInUseSchema = z.object({ pageOpen: z.boolean() });
// types.ts
export type BrowserInUse = z.infer<typeof browserInUseSchema>;
// BrowserService gains:
inUse(signal?: AbortSignal): Result<AsyncIterable<BrowserInUse>, BrowserDomainError>;
// router.ts: browser.inUse — a subscription that yields the current answer at once and then on every change
```

- Refused exactly as `watch` is, before anything starts: `NotOffered` → `FORBIDDEN`, `NoDisplay` → `PRECONDITION_FAILED`.
- A Chromium that is not running answers `{ pageOpen: false }`; so does one whose DevTools endpoint does not answer.
- The blank-address list moves to `agent-runtime-api` as `isBlankAddress(url: string): boolean`, exported from the package index, so the runtime and the UI's `tabLabel` read the same list.

## Sub-issues

| #     | Title                                                  | Scope                                                                                                      | Depends on |
| ----- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- | ---------- |
| ✅ 01 | The runtime says whether a page is open                | `browser.inUse` in the contract and the runtime; the shared blank-address list                             | —          |
| 02    | The agent menu lists Browser only while a page is open | menu follows `inUse`; old runtimes keep it; acceptance driver opens a fresh browser from the palette; docs | 01         |
| 03    | The Browser Card in the chat                           | card replaces the chip: default, hover ⋮, selected, unavailable; glossary                                  | —          |
| 04    | The panel as the Figma draws it                        | tab bar always, address row, sign-in note, waiting states; acceptance driver; docs, glossary               | —          |

Implement in order 01 → 02 → 03 → 04: the backend lands first; 03 and 04 depend on neither.

## Conventions & glossary

- **Browser Panel** — the panel beside the chat showing the agent's one browser (glossary entry exists; slice 04 updates it).
- **Browser Card** — the card in a chat for a page the agent opened in its browser; it opens the Browser Panel on that page (new; slice 03 adds it to `docs/ubiquitous-language.md`).
- **Page open** — a tab whose address is not blank, per decision 3.
- **Front tab** — the tab on screen, the architecture page's *active tab*; use "active tab" in code and docs.
- Apply `/typescript-engineering` to `agent-runtime` and `agent-runtime-api`, and `/react-ui-engineering` to `packages/ui`.
- Every code comment carries a typed prefix (`UNIT_BOUNDARY_DESCRIPTION`, `TEST_OVERVIEW`, `TEST_SCENARIO`); `check:comment-types` fails otherwise.
- Copy is the design's; where these files quote a string, use it verbatim.
- No new tests unless a slice says so; existing tests whose expectations the design changes are updated in the same slice.
- An architecture page that a slice changes gets its `Last verified:` date bumped ([`docs/guidelines/documentation-guidelines.md`](../../guidelines/documentation-guidelines.md)).

## Whole-feature smoke test

On the local cluster (`mise run cluster:*`, see the `cluster-ops` skill), with an agent that requires named connections:

1. Fresh agent, new chat: the agent menu has no **Browser**.
   ⌘K → "toggle browser" opens the panel: one tab in the tab bar, + after it, ⋯ and × at the right; back, forward, the address box with reload; the sign-in note with the **Agent Settings** link, which opens the agent's settings on Browser.
2. Close the panel.
   Ask the agent to start a small server and show it.
   The reply carries a Browser Card — `localhost:<port>/…`, "Browser" under it; the panel opens by itself once; the card is selected; the agent menu now lists Browser, checked.
3. Hover the card: gray, ⋮ with Restart browser and Clear browser data.
   Restart shows a spinner with neutral text, no red.
4. Open a second chat of the same agent: Browser is listed there too; opening it shows the same tab.
5. In the panel close the page's tab (leaving the blank one): within a few seconds Browser leaves the agent menu.
6. An agent that does not require named connections: its card reads "The browser isn't offered on this agent."
   and does nothing on click.
7. `mise run check` and `mise run test` pass; the `@ui` browser scenarios of `packages/e2e/acceptance/features/agents/browser.feature` pass on the cluster (`E2E_VIRTUALIZATION=1`).

## Delivery

Each sub-issue is one atomic commit.
The whole feature lands as a single PR for https://github.com/dam-agents/dam/issues/6974.
