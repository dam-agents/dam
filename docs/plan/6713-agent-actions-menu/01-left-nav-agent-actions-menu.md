# 01 — Agent actions menu in the left nav

**Part of:** One agent actions menu in the left nav and on Home — see [README](./README.md)

## Context

Build the shared `AgentActionsMenu` the README specifies and put it on every agent row in the left nav: own agents and **Shared with me**.
Each row then reveals only **New session** and **⋮**; the Agent settings wrench goes, since Agent settings is in the menu.
Delete and Leave move the person to Home only when the removed agent was on screen.
Apply the **/react-ui-engineering** skill throughout.

## Implementation plan

1. **`agents/components/agent-actions-menu.tsx` (new)** — `AgentActionsMenu({ agent, onNavigate?, dense? })`, exactly the README's table:
   - `RowActionsMenu` with `label="Agent actions"`, `testId="agent-actions-menu"`, `stopPropagation`, `dense` passed through (the sidebar uses `dense`, Home will not).
   - Reads `useAgents().data?.availableChannels`, `useStore(s => s.openAgentSettings)`, `useAgentManagement()`.
   - Local state for the open dialog: `{ kind: "rename" } | { kind: "bind"; messenger: BindMessenger } | null`; renders `RenameAgentDialog` / `MessengerBindDialog` outside the menu, as `sessions/components/agent-menu.tsx` does for Rename.
   - Items that open a dialog, a confirmation or the settings modal run after the menu closes (README → Approach); `onNavigate?.()` runs after the settings items, so the mobile sidebar closes as it does today.
   - Groups separated by `DropdownMenuSeparator`, with no separator around an empty group; Delete and Leave with `tone="danger"`.
   - A `UNIT_BOUNDARY_DESCRIPTION` saying what it holds, that items the viewer may not use are hidden, and that it is the same menu on the sidebar and Home.
2. **`agents/components/sidebar-agent-actions.tsx`** — replace both exports with one `SidebarAgentActions({ agent, canStart, onNewSession, onNavigate })`: the New session `RowIconButton` (only when `canStart`) followed by `<AgentActionsMenu agent={agent} dense onNavigate={onNavigate} />`.
   Remove the wrench, `SidebarSessionActions`, `hasChannelActions` and the `Channels` type when nothing else uses them (`git grep` first).
3. **`agents/components/sidebar-agents.tsx`** — pass `<SidebarAgentActions agent={agent} canStart onNewSession={…} onNavigate={onNavigate} />`; drop the `binding` state, the `MessengerBindDialog` render, `available` and `actionCount`.
4. **`agents/components/sidebar-agent-row.tsx`** — drop the `actionCount` prop and `ACTIONS_PADDING`'s map: the revealed actions are always two buttons, so keep the single `pr-[60px]` pair (today's `2` entry).
   Update its doc comment if it names the wrench.
5. **`agents/components/sidebar-shared-agents.tsx`** — every row gets actions now:
   - holds `sessions`: `SidebarAgentActions` with `canStart`;
   - does not: `SidebarAgentActions` with `canStart={false}` (⋮ only); its click still opens settings.
   - `SharedAgentRow`: keep the actions revealed while the menu is open and on focus, as the own row does — add the `group-has-[[data-state=open]]/agent:` variants for opacity, pointer events and the right padding (`pr-15` today; use `pr-[60px]` when the row can start, `pr-[34px]` when it shows only ⋮).
     Also hide the filtered mark on `group-has-[[data-state=open]]` as the own row does.
   - Update the section's `UNIT_BOUNDARY_DESCRIPTION`.
6. **`sandboxes/hooks/use-agent-management.ts`** — the landing rule from the README for both `remove` and `leave`: after the confirmation, read `useStore.getState()`; when `agentSettings?.agentId === agent.id` call `closeAgentSettings()`; when that or `view === "chat" && selectedAgent === agent.id` held, `setView("home")`; otherwise do not navigate.
   Update its doc comment.
   (`agent-management-actions.tsx` and `people-section.tsx` render inside that agent's settings modal, so they keep going Home.)
7. **Tests that break** — update, don't delete:
   - `__tests__/unit/sidebar-agent-actions.test.ts`: rewrite its overview and scenarios to the new row — New session and the Agent actions ⋮ always, no wrench; the menu's items for an owner (all) and an editor (only what they hold, Leave in place of Delete); messenger items only where the installation has them.
   - `__tests__/unit/chat-agent-settings-modal.test.ts` (~line 268–300): "a sidebar row's wrench … opens the modal for another Agent over a chat" becomes the row's ⋮ → Agent settings.
   - `__tests__/unit/sidebar-rows.test.ts`, `agent-editors.test.ts`, `create-agent-menu.test.ts`: fix whatever references `actionCount`, the wrench, `SidebarSessionActions` or `sidebar-agent-menu`.
   - e2e: `git grep -n "sidebar-agent-menu\|Agent settings" packages/e2e` and switch any sidebar-row use to `agent-actions-menu` → Agent settings (the Home card's `03-agent` step is slice 02's).
8. **`docs/architecture/home-feed.md`** (line "An Agent's row shows a blue dot …"): the hover actions are **New session** and the **Agent actions** ⋮ with the items above, each shown only to a viewer who may use it; a Shared with me row has the same menu, with Leave for an Agent Editor.
   Mention that Delete or Leave goes to Home only when that agent was on screen.
   Bump its `Last verified:` date.
   If `agent-editors.md` says where an editor leaves an agent, add the sidebar menu there.

## Acceptance criteria

- [ ] An own agent's row reveals exactly two controls on hover: **New session** and **Agent actions** (⋮); no Agent settings wrench.
- [ ] For the owner, ⋮ lists Rename, Add to Slack channel / Add to Telegram chat (only those the installation has), Add editors, Agent settings and Delete, in three groups split by dividers.
- [ ] For an Agent Editor, ⋮ on a Shared with me row lists only the items whose permission they hold, plus Agent settings and Leave; never Delete without `delete`, never Add editors without `editors`.
- [ ] A Shared with me row without `sessions` shows ⋮ but no New session; its click still opens settings.
- [ ] While ⋮ is open on any row, the row keeps its actions visible after the pointer leaves.
- [ ] Rename opens the Rename agent dialog; Add to Slack/Telegram opens the bind dialog; Add editors opens settings on People; Agent settings on General.
- [ ] Deleting or leaving an agent other than the one on screen leaves the current view as it was; deleting the shown agent (chat or settings) lands on Home with the settings modal closed.
- [ ] Opening ⋮ never selects the row or opens the agent.
- [ ] `home-feed.md` describes the new row; `mise run check` and `mise run test` pass.

## Smoke test

- `mise run //packages/ui:test -- sidebar-agent-actions chat-agent-settings-modal sidebar-rows agent-editors` then `mise run check` (also `check:format` and `check:lint` explicitly).
- Manual, local cluster with the UI built from this branch: steps 1, 2 and 5 of the README's whole-feature smoke test (left nav only).

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
