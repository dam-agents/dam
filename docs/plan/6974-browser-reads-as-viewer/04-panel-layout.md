# 04 — The panel as the Figma draws it

**Part of:** The agent's browser reads as a viewer — see [README](./README.md)

## Context

The panel's header today is one row: back, forward, an address box, a separate new-tab button, a ⋮ and the X, with the tab bar under it from two tabs on.
The Figma's `Browser` frames draw two rows:

- **Tabs:** always shown, + right after the last tab, and ⋯ and × at the far right.
- **Address row:** back, forward, and the address box with reload inside it.

Under them come the sign-in note with its new text and link, and waiting states that never look like a failure while the browser retries (README, decisions 7, 8, 10).
The panel's control hook and the runtime's procedures stay as they are.

## Implementation plan

Apply `/react-ui-engineering`.

1. **Top row.** In `packages/ui/src/modules/browser/components/docked-browser-panel.tsx`, the `DockedPanelHeader` holds:
   - `BrowserTabBar`, then the + button (`aria-label` and tooltip "New tab", `openTab` as today) placed right after the last tab, inside the bar's scroll area so it follows the tabs.
   - A spacer, then `RowActionsMenu` with `horizontal` (the design's ⋯), label "Browser actions", holding Restart browser and Clear browser data.
     Use the hook slice 03 extracted, if it has landed; else keep today's handlers.
   - `SidePanelCloseButton` last.
2. **Tabs always.** `showsTabBar` (`packages/ui/src/modules/browser/lib/tabs.ts`) shows the bar from one tab on.
   A runtime too old to report tabs (`tabs` undefined) shows no tabs but keeps the + in the top row.
   Restyle `browser-tab.tsx` and `browser-tab-bar.tsx` to the Figma:
   - Each tab is a rounded label, the active one on a muted fill, without borders.
   - Keep each tab's close control, keyboard handling and the overflow list as they are.
3. **Address row.** A second row under the header: back, forward, and the address `form`, with reload or stop inside the box as today.
   Keep the loading bar at the header's bottom edge, and every `aria-label`: `Address in the agent's browser`, `Back`, `Forward`, `Reload`, `Stop loading`.
4. **Sign-in note.** The text becomes "Sign-ins made here are stored in this agent, and the agent can use them.
   Clear them any time from the Agent Settings".
   - **Agent Settings** is an inline link-styled button calling `openAgentSettings(agentId, "browser")` from the agent-settings slice (`packages/ui/src/modules/sandboxes/store.ts`).
   - `SIGN_IN_NOTICE_KEY` stays, so a dismissed note stays dismissed.
5. **Waiting states.** In the overlay block:
   - `browser.state === "failed"` while the runtime retries: no `ErrorFilled`; a `Spinner` with `{message} Retrying…` in muted text, and the Restart browser button.
   - `connection === "disconnected"`: a `Spinner` with "The connection to the agent's browser closed.
     Reconnecting…", and the Reconnect button.
   - `connection === "unavailable"` keeps its red `ErrorFilled`; it is final.
   - Starting and the slow-start notice stay as they are.
6. **Acceptance driver.** `packages/e2e/acceptance/src/drivers/ui/browser.ts`:
   - `expectTabs(…, 1)` now expects one tab in `browser-tabs`.
   - `close(…, undefined)` closes the only tab through its close button instead of skipping.
   - The "New tab" button name stays.
   - Update its `UNIT_BOUNDARY_DESCRIPTION`.
7. **Docs.**
   - `docs/architecture/browser-panel.md` → **Tabs**: the tab bar shows from one tab on.
     **Sign-ins and lifetime**: the note points to the Agent Settings.
     Bump `Last verified:`.
   - In `docs/ubiquitous-language.md`, update **Browser Panel**: its tab bar, and that the agent menu lists it while its browser has a page open, if slice 02 has not already.
   - Run `/doc-drift`.
8. Update unit tests whose expectations change: `browser-tabs`, `browser-new-tab`, `browser-slow-start`, `chat-dock-close` under `packages/ui/src/__tests__/unit`.

## Acceptance criteria

- [ ] With one tab, the top row shows that tab, + right after it, then ⋯ and × at the right end; a second tab appears before the +.
- [ ] The second row shows back, forward, and the address box with reload inside it; a new tab's box reads "Search or enter address".
- [ ] ⋯ holds Restart browser and Clear browser data; × closes the panel.
- [ ] The sign-in note reads the new text; **Agent Settings** opens the agent's settings on Browser; Got it hides it for good, and a note dismissed before this change stays hidden.
- [ ] A retrying browser and a closed connection show a spinner and neutral text with their button, no red icon; an image without a display still shows the red icon.
- [ ] The `@ui` scenarios of `browser.feature` pass with the updated driver, the only-tab close included.
- [ ] `mise run check` and `mise run test` pass.

## Smoke test

- `mise run check` and `mise run test`.
- With the UI from the branch, compare the panel against the Figma's `Agent opens browser`, `Browser - new tab` and `Browser - Overflow menu` frames: one tab, then + to two, ⋯ menu, ×, the note's link.
- For the waiting states, stop the browser under the panel (`agent-browser close` in the agent's terminal) and watch the spinner, never the red icon.
- `E2E_VIRTUALIZATION=1` run of the `@ui` browser scenarios.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
