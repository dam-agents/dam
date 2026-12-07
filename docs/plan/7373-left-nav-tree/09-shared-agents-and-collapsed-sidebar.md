# 09 — Shared Agents and the collapsed sidebar

**Depends on:** 06-recent-rows-and-counts
**Part of:** the left nav tree — see [README](./README.md)

## Context

Two parts of the sidebar still show today's nav while the tree is on: the Shared with me section, and the two flyouts of the collapsed sidebar.
This slice brings both into the tree.

A Shared Agent is a different case from an owned one.
The attention record holds only the owner's rows, and an Agent Editor gets no unread marks for a Shared Agent ([home-feed](../../architecture/home-feed.md), [agent-editors](../../architecture/agent-editors.md)).
So a Shared Agent's group reads the agent's own session list, and that wakes the agent.
It is the one exception to "the tree never wakes an agent", and it happens only on the user's click.

## Implementation plan

Apply the `/react-ui-engineering` skill.

### Shared Agents in the tree

1. With the tree on, `packages/ui/src/modules/platform/components/sidebar/sidebar-content.tsx` stops rendering `SidebarSharedAgents`.
   The tree renders a "Shared with me" label and one group for each agent from `useSidebarSharedAgents` (`packages/ui/src/modules/agents/hooks/use-sidebar-agents.ts`), sorted by name as today.
   The section is hidden when nothing is shared.
2. **Folded by default**, whatever the stored fold state of owned agents is.
   A folded Shared Agent shows its header only: no summary line, no badge, no counts.
3. **Header**: as an owned agent's, with the differences `SharedAgentRow` has today (`packages/ui/src/modules/agents/components/sidebar-shared-agents.tsx`):
   - no drag and no keyboard reorder;
   - a disabled agent stays listed, cannot be unfolded, and its name opens what a click on it opens today;
   - a viewer without the `sessions` permission cannot unfold: the name opens the agent's settings, as today, and there is no + button.
4. **Unfolding** mounts `useAgentSessionList(agentId)` and wakes the agent, as the "more" list does in slice 07.
   Show the list's existing loading and failed-to-wake states inside the group.
5. **Rows of an unfolded Shared Agent**, all from the agent's own list:
   - **pinned**: the viewer's pins of this agent, sorted by position.
     A pin on a Shared Agent has `item: null` in `sessionPins.list`, so join each pin with the list's row by session id.
   - **recent**: the Sessions whose `lastPrompts` has an entry for the viewer's own `sub` (`getUser()?.profile.sub` in `packages/ui/src/auth.ts`), newest first, at most three, pinned excluded.
     Compute it from the pages the list has loaded.
     This is a known limit: a Session the viewer wrote in long ago, outside the loaded pages, is found through the "more" list instead.
   - **the "N more" line**: with no number and no counts, only "More"; it opens the "more" list of slice 07.
6. **Marks**: working and failed only.
   Never the unread dot, and never a badge.
   The list's `rowState` already returns `unread` only for own agents; keep it that way.
7. Put the "viewer's recent rows from a session list" rule in a pure function in the nav-tree module's `lib/`.

### The collapsed sidebar

8. `packages/ui/src/modules/platform/components/sidebar/sidebar.tsx`, `CollapsedRail`: with the tree on, render one `SidebarFlyout`, labelled "Agents", that shows the tree; drop the "Sessions" flyout.
9. Its badge is on when any owned agent has unread or failed by the folded-agent rule of slice 06.
   Reuse that function; do not read `useActivitySessions` for it.
10. The flyout's content box is 280px wide.
    Check that a row, its menu and the "more" list fit; the "more" list may open over the page beside the flyout.
11. With the tree off, both flyouts render as today.

## Acceptance criteria

- [ ] With the tree on, Shared Agents show as folded groups under "Shared with me", with no badge and no counts.
- [ ] Unfolding a sleeping Shared Agent wakes it; leaving it folded never does.
- [ ] An unfolded Shared Agent shows the viewer's own pinned rows and the viewer's own recent rows, not the owner's.
- [ ] A Session only the owner wrote in is not among an editor's recent rows.
- [ ] No row of a Shared Agent shows the unread dot.
- [ ] A viewer without the `sessions` permission cannot unfold the agent and sees no + button.
- [ ] The collapsed sidebar shows one Agents flyout with the tree, and its badge follows the folded-agent rule.
- [ ] With the tree off, Shared with me and both flyouts are unchanged.

## Smoke test

```sh
mise run //packages/ui:check
mise run //packages/ui:test
mise run check:comment-types
```

`packages/ui/src/__tests__/unit/shared-agent-session-list.test.ts` and `sidebar-shared-disabled-agent.test.ts` cover today's behaviour and must stay green.

Then, on the local cluster with two users (the dev cluster has `editor` and `dev2`), after `mise run cluster:build ui` and a hard reload:

1. As the owner, add the second user as an editor of one agent, and send a prompt in a chat.
2. As the editor, turn the tree on.
   The agent shows folded under Shared with me, with no badge.
3. Unfold it: the agent wakes; no recent rows show yet, because the editor wrote in none.
4. As the editor, start a chat with + and send a prompt: it becomes a recent row.
   The owner's chat is not among them.
5. Collapse the sidebar: one Agents flyout opens the tree.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
