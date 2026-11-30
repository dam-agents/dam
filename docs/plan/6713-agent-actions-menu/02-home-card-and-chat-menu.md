# 02 — Home card menu and chat menu tidy-up

**Depends on:** 01-left-nav-agent-actions-menu
**Part of:** One agent actions menu in the left nav and on Home — see [README](./README.md)

## Context

Put slice 01's `AgentActionsMenu` on the Home agent card in place of its Agent settings wrench, so Home offers the same actions as the left nav, Delete included.
In the same slice, the chat header's agent menu keeps the designer's layout but gains a divider below Rename and shows Rename and Add editors only to a viewer who holds `settings` / `editors`; it gets no messenger items, Delete or Leave.
Apply the **/react-ui-engineering** skill throughout.

## Implementation plan

1. **`agents/components/agent-row.tsx`** (the Home card) — replace the wrench `Button` with `<AgentActionsMenu agent={agent} />` (not `dense`; the card's controls are `icon-sm`).
   Keep `UpdateAvailableAction` before it.
   - Remove the `onConfigure` and `configureLabel` props and the `Tools` import.
   - The card's `onClick` opens the agent: the menu's trigger already stops propagation (`stopPropagation`); also make sure a click on a menu **item** or inside a dialog the menu opens does not reach the card — the menu content and the dialogs render in portals, but React still bubbles synthetic events through the tree, so stop propagation on the menu content (`contentProps={{ onClick: e => e.stopPropagation() }}` via `AgentActionsMenu`) and check the dialogs the same way.
   - The card's hover style ignores hovers over its other buttons (`hover:not-has-[button:not([data-row-main]):hover]`); confirm the ⋮ trigger is a `button` so it still counts.
2. **`agents/components/sandbox-list.tsx`** — drop `openAgentSettings`, `onConfigure` and `configureLabel`.
3. **`sessions/components/agent-menu.tsx`** (chat header):
   - Add a `DropdownMenuSeparator` right after Rename.
   - Render Rename only when `holds(agent.access, "settings")`, Add editors only when `holds(agent.access, "editors")`; drop a separator that would then sit next to another or at an edge.
   - Update its `UNIT_BOUNDARY_DESCRIPTION` (the divider, the permission checks).
4. **Tests that break** — update, don't delete:
   - `__tests__/unit/chat-agent-menu.test.ts`: the item order now has a divider after Rename; its `ALPHA` agent has `permissions: []`, so give it the owner's permissions (at least `settings`, `editors`) for the existing scenarios, and adjust its `TEST_OVERVIEW`.
     If an existing scenario covers an editor, make it expect Rename / Add editors hidden.
   - `__tests__/unit/chat-agent-settings-modal.test.ts` (~line 313–335): "a Home agent card's wrench, named Agent settings" becomes the card's ⋮ → Agent settings; the modal still opens over Home and stays there.
   - `__tests__/unit/assistant-greeting.test.ts:217` and any other test that renders `AgentRow` / `SandboxList`: fix props and expectations.
   - e2e `packages/e2e/playwright/src/tests/smoke/03-agent.spec.ts` (~line 88): instead of pressing the card's **Agent settings** button, open the card's **Agent actions** menu and choose **Agent settings** (or choose **Delete** straight from the menu, if the spec's intent is deleting the agent — keep the spec's existing assertions on the confirmation dialog either way).
5. **`docs/architecture/chat-view.md`**:
   - line 15: the agent menu has a divider after Rename, and Rename / Add editors show only to a viewer who may use them;
   - line 28: the sidebar row's and the Home card's way into settings is now their **Agent actions** ⋮ → Agent settings, not a wrench.
     Bump `Last verified:`.
     Also grep `docs/architecture` for other mentions of the Home card's wrench (`git grep -n -i "wrench" docs/architecture`) and update them.

## Acceptance criteria

- [ ] A Home agent card shows **Agent actions** (⋮) and no wrench; its items are the same as the left nav's for the same viewer, Delete included for the owner.
- [ ] Opening ⋮, choosing an item, or using a dialog it opens never opens the agent behind the card.
- [ ] The Update action still shows on a card with an update pending, before ⋮.
- [ ] The chat header's agent menu reads Rename, a divider, the panel toggles, a divider, Add editors, a divider, Agent settings, for the owner.
- [ ] For a viewer without `settings`, the chat menu has no Rename (and no leading divider); without `editors`, no Add editors (and no orphan divider).
- [ ] Deleting an agent from its Home card stays on Home.
- [ ] `chat-view.md` matches; `mise run check`, `mise run test` and the `03-agent` e2e spec pass.

## Smoke test

- `mise run //packages/ui:test -- chat-agent-menu chat-agent-settings-modal assistant-greeting` then `mise run check` (also `check:format` and `check:lint` explicitly).
- `03-agent` against a local cluster built from this branch (see the `cluster-ops` skill for running one smoke spec).
- Manual: steps 3, 4 and the chat-menu part of 5 of the README's whole-feature smoke test.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
