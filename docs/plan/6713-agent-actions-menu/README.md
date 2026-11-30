# One agent actions menu in the left nav and on Home

> Working plan — temporary, committed on the feature branch.
> Deleted once the feature ships.

**Issue:** https://github.com/dam-agents/dam/issues/6713

## Goal

Starting a new chat is the obvious action on an agent's row in the left nav, and every other agent action sits in one ⋮ menu wherever the agent appears in a list: on the agent's row in the left nav (own agents and **Shared with me**) and on its card on Home.
The menu holds Rename, Add to Slack channel, Add to Telegram chat, Add editors, Agent settings, and Delete — or Leave, for an Agent Editor.
A person sees only the items they may use.
The chat header's agent menu keeps the designer's layout and gains a divider below Rename.

## Approach

UI only (`packages/ui`); no API, tRPC or schema change.
The pages this touches: [`home-feed.md`](../../architecture/home-feed.md) (the sidebar's agent rows, line "An Agent's row shows a blue dot …"), [`chat-view.md`](../../architecture/chat-view.md) (the agent menu and the ways into settings), [`agent-editors.md`](../../architecture/agent-editors.md) (what an editor may do).

**Today, on `main` after #6863:**

- An own agent's row (`agents/components/sidebar-agent-row.tsx`, rendered by `sidebar-agents.tsx`) reveals on hover `SidebarAgentActions` (`agents/components/sidebar-agent-actions.tsx`): New session, the Agent settings wrench, and an **Agent actions** ⋮ (`RowActionsMenu`, test id `sidebar-agent-menu`) holding only Add to Slack channel / Add to Telegram chat, shown only where the installation has a messenger.
  The row's right padding switches on `actionCount: 2 | 3`.
  The session filter is already gone from the row (#6863 put it on the Sessions header); the row keeps a passive "filtered" mark, which stays.
- A **Shared with me** row (`sidebar-shared-agents.tsx`, its own `SharedAgentRow`) reveals `SidebarSessionActions` (New session + wrench) when the viewer holds `sessions`, and nothing otherwise.
  Its actions hide on pointer-out even while a menu is open.
- The Home card (`agents/components/agent-row.tsx`, rendered by `sandbox-list.tsx`) ends with `UpdateAvailableAction` and the wrench, labelled by the `configureLabel` prop.
- The chat header's menu (`sessions/components/agent-menu.tsx`): Rename, the panel toggles (Artifacts, File tree, Browser, Processes, Git Changes), a divider, Add editors, a divider, Agent settings — the designer's menu from `feat/chat-ui-refresh` `ffda96bb4`.
  It checks no permission.
- `MessengerBindDialog` (`sandboxes/components/channels/messenger-bind-dialog.tsx`) takes only the messenger; `RenameAgentDialog` (`agents/components/rename-agent-dialog.tsx`) takes the agent.
- `useAgentManagement()` (`sandboxes/hooks/use-agent-management.ts`) runs Delete and Leave behind their confirmations, for the General and People sections and the command palette.
  `remove` always calls `setView("home")`; `leave` never navigates.

**The shared piece — `AgentActionsMenu`** (new, `agents/components/agent-actions-menu.tsx`): the ⋮ button (`RowActionsMenu`, label **Agent actions**, test id `agent-actions-menu`, `stopPropagation`) and its items, in three groups split by `DropdownMenuSeparator`, an item shown only when its condition holds:

| Group | Item                 | Icon (Carbon)             | Shown when                                                | Does                              |
| ----- | -------------------- | ------------------------- | --------------------------------------------------------- | --------------------------------- |
| 1     | Rename               | `Edit`                    | `holds(access, "settings")`                               | opens `RenameAgentDialog`         |
| 1     | Add to Slack channel | `ConnectionIcon slack`    | installation has Slack and `holds(access, "channels")`    | opens `MessengerBindDialog`       |
| 1     | Add to Telegram chat | `ConnectionIcon telegram` | installation has Telegram and `holds(access, "channels")` | opens `MessengerBindDialog`       |
| 2     | Add editors          | `UserFollow`              | `holds(access, "editors")`                                | `openAgentSettings(id, "people")` |
| 2     | Agent settings       | `Settings`                | always                                                    | `openAgentSettings(id)`           |
| 3     | Delete               | `TrashCan`, danger        | `holds(access, "delete")`                                 | `useAgentManagement().remove`     |
| 3     | Leave                | `Exit`, danger            | `access.role === "editor"`                                | `useAgentManagement().leave`      |

Group 2 always shows, so the menu is never empty; an empty group draws no separator.
The menu owns its two dialogs, as `AgentMenu` owns its Rename dialog.
The installation's channels come from `useAgents().data?.availableChannels`.
The icons follow the chat agent menu (`Edit`, `UserFollow`, `Settings`, size 13) and the issue's mock; Delete and Leave are `DropdownMenuItem tone="danger"`, as the session row menu's Delete session (`sessions/components/session-row.tsx`).
An item that opens a dialog or a confirmation runs after the menu has closed, as `session-row.tsx` does with its `afterMenu` ref, so focus returns cleanly and the dialog is not dismissed by the menu's own close.

**Delete and Leave land where the agent was shown** (one rule, in `useAgentManagement`, so settings, the palette and the menu all follow it): after the person confirms, close the settings modal if it belongs to that agent, and go to Home only when the agent was on screen — its chat (`view === "chat" && selectedAgent === id`) or its settings modal (`agentSettings?.agentId === id`).
Otherwise the person stays where they are.
The sidebar already drops an agent view whose agent is gone (`viewGone` in `sidebar-agents.tsx`).

## Sub-issues

| #   | Title                                   | Scope                                                                                                                                  | Depends on |
| --- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| 01  | ✅ Agent actions menu in the left nav   | `AgentActionsMenu`; own and Shared with me rows show new chat + ⋮; wrench gone; Delete/Leave landing rule; `home-feed.md`              | —          |
| 02  | ✅ Home card menu and chat menu tidy-up | ⋮ on the Home card in place of the wrench; divider below Rename and permission checks in the chat menu; e2e `03-agent`; `chat-view.md` | 01         |

## Conventions & glossary

- **Agent Permission** (glossary): every check asks for a permission, never the role — `holds(agent.access, …)` from `agents/lib/agent-permissions.ts`.
  The one exception is **Leave**, which only an Agent Editor can do; it keeps the role check the command palette already uses (`agent-commands.ts`).
- **Hidden, not disabled:** an item the viewer may not use is not rendered, as in the command palette.
- **New session** stays the icon's label (`AddComment`), as everywhere in the UI; the issue's "new chat" means this icon.
- User-facing strings: Rename, Add to Slack channel, Add to Telegram chat, Add editors, Agent settings, Delete, Leave; the ⋮ is labelled **Agent actions**.
- Every component, hook and test file keeps its `UNIT_BOUNDARY_DESCRIPTION` / `TEST_OVERVIEW` / `TEST_SCENARIO` comments current; update each one whose behavior changes.
- Apply **/react-ui-engineering** to every change here (all of it is `packages/ui`).
- Existing unit tests that assert the old icons are updated to the new behavior, not deleted; no new test files unless a slice says so.

## Whole-feature smoke test

On a local cluster (`mise run cluster:install`, then the UI; see the `cluster-ops` skill), signed in as an owner with at least two agents, one of them shared with a second user, and Slack or Telegram configured if available:

1. Left nav, hover an own agent: only **New session** and **⋮** show.
   ⋮ lists Rename, Add to Slack/Telegram (if configured), a divider, Add editors, Agent settings, a divider, Delete.
   Each item works: Rename renames, Add editors opens settings on People, Agent settings on General, Delete asks and removes the agent.
2. With agent A's chat open, delete agent B from B's row: the chat of A stays.
   Delete A from A's row: Home opens.
3. Home: each card shows ⋮ (no wrench) with the same items; opening it does not open the agent; Update still shows when an update is pending.
4. Chat header: the agent menu shows Rename, a divider, the panel toggles, Add editors, Agent settings.
5. As the second user (Agent Editor): the **Shared with me** row shows New session and ⋮; ⋮ has only what the editor holds (no Add editors, no Delete), Agent settings, and **Leave**; Leave asks, then the row disappears.
   In the chat menu Rename and Add editors are absent when not held.
6. `mise run check` and `mise run test` pass.

## Delivery

Each sub-issue is one atomic commit.
The whole feature lands as a single PR for https://github.com/dam-agents/dam/issues/6713.
