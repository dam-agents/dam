# 05 — The tree behind an Internal Feature

**Depends on:** 03-attention-record-failed-prompted-tree, 04-pin-order
**Part of:** the left nav tree — see [README](./README.md)

## Context

This slice adds the switch and the tree's frame: one group for each agent the user owns, with its header, its fold, its + icon, its pinned rows and their marks.
The recent rows, the "N more" line and the folded agent's summary come in slice 06.
With the switch off, the sidebar renders exactly what it renders today.

## Implementation plan

Apply the `/react-ui-engineering` skill, and `/typescript-engineering` for the contract files.
Read [features](../../architecture/features.md) and "The sidebar" in [home-feed](../../architecture/home-feed.md) first.
Open the prototype beside the code: it is the reference for layout and behaviour, not for colours or fonts, which come from the app's own tokens and primitives.

### The Internal Feature

1. `packages/api-server-api/src/modules/features/schemas.ts`: add `"nav-tree"` to `featureIdSchema`, after `"security-check"` and before `"slack-owner-requests"`, so the internal ids stay together.
2. `packages/api-server-api/src/modules/features/modes.ts`: add the entry `"nav-tree": { level: "internal", issue: 7373, since: "v0.3.7" }` at the same place.
3. `helm/templates/_validators.tpl`: add `"nav-tree"` to `platform.internalFeatures`, in the same order as the schema.
   `packages/api-server/src/__tests__/unit/feature-modes.test.ts` compares the two lists in order.
4. `packages/ui/src/modules/features/lib/feature-rows.ts`: add the row's label and one-line promise.
   The record is typed by `FeatureId`, so the UI does not compile without it.
5. `docs/architecture/features.md`: add the feature to "The internal features today".
6. Add the `feature:internal` label to issue #7373, as that page asks.

### The module

Create `packages/ui/src/modules/nav-tree/`:

- `api/queries.ts`: `useNavTreeEnabled()`, which reads `useFeatures().data?.["nav-tree"] ?? false`, and the query hook for `attention.treeForOwner`.
  Refresh the tree query on the same hint that refreshes `useAttention` (`packages/ui/src/modules/home/api/queries.ts`).
- `components/`: the tree, a group, a group header, a session row, the mark.
- `hooks/`: the fold state, and the rows of one group.
- `lib/`: pure helpers, such as the mark of a row.

Flat files, kebab-case, no barrel file.

### Where the sidebar switches

7. `packages/ui/src/modules/platform/components/sidebar/sidebar-content.tsx`: the scroll box `sidebar-sections` holds three children today: `SidebarAgents`, `SidebarSharedAgents` and `SidebarSessions`.
   When the feature is on, render the tree in place of `SidebarAgents` and `SidebarSessions`.
   Keep `SidebarSharedAgents` as it is in this slice; slice 09 moves Shared Agents into the tree.
   Slice 09 also handles the collapsed rail in `sidebar.tsx`.
8. The store keeps an agent view, `sidebarAgent` (`packages/ui/src/modules/platform/store/sidebar.ts`).
   The tree never sets it.
   Clear it when the tree mounts, so a user who turns the switch on inside an agent view does not keep a hidden filter.

### A group

For each agent from `useSidebarAgents` (`packages/ui/src/modules/agents/hooks/use-sidebar-agents.ts`), in the user's manual order:

9. **Header**: fold arrow, avatar, the agent's full name on up to two lines, a + button, the agent's ⋮ menu.
   - A click on the name or the arrow folds or unfolds the group.
   - The + button starts a new session with `useStartSession` (`packages/ui/src/modules/sessions/hooks/use-start-session.ts`), and unfolds the group.
   - The ⋮ menu is the existing `AgentActionsMenu` through `SidebarAgentActions`.
   - Keep the agent's "stopped" mark and the Shared icon that `SidebarAgentRow` shows today.
   - The header sticks to the top of the scroll box while its group scrolls.
   - An agent with no rows shows no arrow.
   - Reordering agents by drag and by Alt+Arrow keeps working: reuse `useOrderDrag` and `useSidebarOrderActions` on the header.
10. **Fold state**: a browser preference for each user.
    Use the helpers in `packages/ui/src/lib/persisted-prefs.ts`, with the user's `sub` in the stored value, as `packages/ui/src/modules/command-palette/hooks/use-palette-storage.ts` does.
    An owned agent starts unfolded.
11. **Pinned rows**: the pins of this agent from `useSessionPins` (`packages/ui/src/modules/sessions/api/session-pins.ts`), sorted by `position`.
    A pin whose `item` is null has no row in the record; show it with its session id as today's `sessionTitleLabel` does.

### A row

12. One line: the mark, the title, the ⋯ menu.
    Build a new row component in the module.
    Do not extend `SessionRow` (`packages/ui/src/modules/sessions/components/session-row.tsx`): it carries the second line, spend, draft and background-work marks the tree leaves out, and today's nav still needs it unchanged.
13. **The mark**, from the `AttentionItem`:
    - failed: `item.failed`;
    - working: `item.working` and the agent is running, as `toActivitySessions` decides today;
    - unread: `isUnreadAttention`, never for the open Session;
    - else no mark.
      In that order.
      Marks use no colour beyond the foreground token, and the title is never bold.
      Each mark has an accessible name.
14. **Hover** shows the time and the state, such as "Unread, finished 4m ago", in the existing `Tooltip`.
15. **A click** opens the Session with `useOpenSession` (`packages/ui/src/modules/sessions/hooks/use-open-session.ts`).
    The open Session's row has the selected background.
16. **The ⋯ menu and the context menu**: Pin or Unpin, Rename, Export telemetry when the install has telemetry, Delete.
    Reuse `useSessionRowActions` and `useSessionPinActions`, `RenameSessionDialog` and `RowActionsMenu`.
    Pinning unfolds the group.

### Test ids

Give the tree its own test ids (`nav-tree`, `nav-tree-group`, `nav-tree-row`, …).
Do not reuse `sidebar-agent-row` or `session-row`: the e2e drivers find today's nav by them.

## Acceptance criteria

- [ ] The Internal features page shows a switch for the tree, off by default.
- [ ] With the switch off, the sidebar's DOM is what it was before this change.
- [ ] With the switch on, the sidebar shows one group for each owned agent in the manual order, and no Sessions section.
- [ ] A click on an agent's name folds its group; a second click unfolds it; the state survives a reload.
- [ ] The + button starts a new session with that agent.
- [ ] Pinned sessions show under their agent, sorted by position.
- [ ] A row shows exactly one of: no mark, the unread dot, the working ring, the failed "!".
- [ ] A failed Session keeps its failed mark after it is opened.
- [ ] The row menu pins, unpins, renames and deletes; Export telemetry shows only when telemetry is on.
- [ ] The tree makes no call that wakes a sleeping agent: with every agent asleep, opening the app starts no machine.
- [ ] `feature-modes.test.ts` passes with the new id in both lists.

## Smoke test

```sh
mise run //packages/api-server-api:check
mise run //packages/api-server:test
mise run //packages/ui:check
mise run //packages/ui:test
mise run check:comment-types
```

Then, on the local cluster, after `mise run cluster:build` for the api-server and the UI, and a hard reload of the tab:

1. Open the Internal features page and turn the tree on.
2. Pin two sessions in one agent from a row's ⋯ menu.
   Both show under that agent.
3. Fold the agent, reload: it is still folded.
4. Click +: a new chat opens.
5. Turn the switch off: today's nav is back, with the same two pins in its Pinned section.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
