# 02 — The agent menu lists Browser only while a page is open

**Depends on:** 01-runtime-page-open
**Part of:** The agent's browser reads as a viewer — see [README](./README.md)

## Context

Today the agent menu lists Browser on every agent that offers the browser, and leads to an empty panel.
With slice 01's `browser.inUse`, the menu lists it only while the agent's browser has a page open (README, decisions 1–4), in every chat of the agent.
The palette keeps its command, and the acceptance suite, which opens the panel from the menu, needs another way in on a fresh browser.

## Implementation plan

Apply `/react-ui-engineering`.

1. **The hook.** Add `packages/ui/src/modules/browser/hooks/use-browser-in-use.ts`: `useBrowserInUse(agentId: string | null, enabled: boolean): boolean`.
   It subscribes to `agentTrpc(agentId).browser.inUse` with `watchWithRetry` (`packages/ui/src/lib/watch-retry.ts`), as `use-browser-control.ts` subscribes to `watch`, and parses with `browserInUseSchema`.
   - Until the first answer: `false`, so the item never shows and then goes.
   - Like `useChangesAvailable`, the last settled answer for the same agent stands while a resubscribe is pending, so the item does not blink on a switch of session.
   - A runtime without the procedure (tRPC `NOT_FOUND` on the path): `true`, never retried — an older image keeps today's behaviour.
   - `FORBIDDEN` or `PRECONDITION_FAILED`: `false`, never retried.
2. **The menu.** In `packages/ui/src/modules/sessions/views/chat-view.tsx`, pass `browser` to `ClassicChatIdentity` only when `canOpenBrowser && selectedAgent && (inUse || docked.browser)`: a panel that is open keeps its checked item, so it can still be closed from the menu.
   Update the `AgentMenu` doc comment in `packages/ui/src/modules/sessions/components/agent-menu.tsx` ("Browser … for an Agent that has them" → while its browser has a page open).
3. **The palette stays.** `packages/ui/src/modules/command-palette/hooks/use-palette-input.ts` keeps `browserOpen` as it is (decision 4); no change, but read it to confirm nothing else keys off the menu.
4. **Acceptance driver.** In `packages/e2e/acceptance/src/drivers/ui/browser.ts`, `openBrowser` opens the panel from the agent menu when it lists Browser, else from the palette: ⌘K / Ctrl+K (`ControlOrMeta+k`), type `toggle browser`, Enter.
   `expectNotOffered` keeps checking that neither the menu item nor the palette command exists.
   Update its `UNIT_BOUNDARY_DESCRIPTION`.
   Find the palette's input and option roles in `packages/ui/src/modules/command-palette/components/`.
5. **Docs.**
   - `docs/architecture/chat-view.md` → **The agent menu**: Browser is listed while the agent's browser has a page open.
   - `docs/architecture/browser-panel.md`: under **The Agent opens a page**, or a short subsection, when the menu lists Browser, the no-launch read behind it, the palette as the way in on a fresh browser, and slice 01's restart finding under **Sign-ins and lifetime**.
   - Bump both pages' `Last verified:`.
   - Run `/doc-drift` on the diff.
6. Update unit tests whose expectations change, chiefly `packages/ui/src/__tests__/unit/chat-agent-menu.test.ts`.

## Acceptance criteria

- [ ] On an agent that offers the browser, with only a blank tab or no Chromium running, the agent menu has no Browser item; the palette still offers "toggle browser".
- [ ] Once the agent opens a page, Browser appears in the menu of every open chat of that agent within ~3 s, with no reload; once the last page closes, it goes.
- [ ] While the panel is open the item is listed and checked, whatever is open.
- [ ] An agent on a runtime without `browser.inUse` lists Browser as today.
- [ ] An agent that does not offer the browser lists it in neither the menu nor the palette.
- [ ] `mise run check` and `mise run test` pass; the browser scenarios still pass through the updated driver.

## Smoke test

- `mise run check` and `mise run test`.
- On the cluster with the UI from the branch: a fresh agent's menu has no Browser; ⌘K "toggle browser" opens the panel; ask the agent to open `http://localhost:<port>` — Browser appears in the menu, checked while the panel is open; close the panel, close the tab through the agent (`agent-browser tab close`) — Browser leaves the menu.
- `E2E_VIRTUALIZATION=1` run of `packages/e2e/acceptance/features/agents/browser.feature` `@ui` scenarios (`e2e:*` tasks).

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
