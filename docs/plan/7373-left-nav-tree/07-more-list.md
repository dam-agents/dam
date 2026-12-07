# 07 — The "more" list

**Depends on:** 02-runtime-search-by-name, 06-recent-rows-and-counts
**Part of:** the left nav tree — see [README](./README.md)

## Context

Everything that is neither pinned nor recent sits behind the "N more" line: old chats, scheduled runs, Slack and Telegram sessions.
This slice makes the line open a list of them beside the tree, with search by name.
This is the one place where the owner's tree reads the agent's own session list, so opening it wakes a sleeping agent, as opening the agent view does today.

## Implementation plan

Apply the `/react-ui-engineering` skill.
The prototype's "more" list is the reference for the layout.

### Opening

1. A click on the "N more" line opens a popover anchored beside the sidebar, using `packages/ui/src/components/ui/popover.tsx`.
   A second click, Escape or a click outside closes it.
   Opening a Session from the list closes it.
2. Only one "more" list is open at a time.
   Which one is open is local state of the tree.

### Rows

3. Read the list with `useAgentSessionList(agentId)` (`packages/ui/src/modules/sessions/hooks/use-agent-session-list.ts`), mounted only while the list is open.
   It already gives the provisional rows from the record while the agent sleeps or wakes, then the agent's own list.
4. **Wake**: opening the list wakes the agent.
   Today `useAutoWakeOnSidebarOpen` (`packages/ui/src/modules/agents/hooks/use-auto-wake-on-sidebar-open.ts`) wakes an agent when its agent view opens; drive it from "this agent's list is open".
   Keep the list's existing states for an agent that fails to wake: the message and the retry.
5. Take out the Sessions the group already shows: pinned and recent.
6. Row state comes from the hook's `rowState`; map it to the four marks of slice 05.
   Ignore `needsApproval`, `draft`, `backgroundWork` and `cost`.
   The mark for failed comes from the Session's `failed`.
7. Each row shows, at its right end, the kind as a word when it is not a chat: "Slack", "Telegram", "scheduled".
   Use `channelTypeOfSession` and `CHANNEL_TYPE_LABELS` from `packages/ui/src/modules/home/lib/activity-filter.ts`.
   On a Shared Agent a row also names the person who started it when that is not the viewer, with `useSenderNames` as `SessionRow` does.
8. Rows have the same ⋯ menu as in the tree, so a scheduled or Slack Session can be pinned from here.

### Sections

9. **Running now**: the working Sessions, with their count.
10. **Earlier**: the rest, newest activity first.
    The runs of one schedule fold into one row with the schedule's name and "N runs"; a click unfolds them in place.
    Group by `scheduleId`.
11. Paging: the hook's `hasNextPage` and `fetchNextPage`, on scroll to the end.

### Nothing moves while the list is open

12. Take a snapshot of the row order when the list opens.
    Later changes update marks in place.
    Sessions that arrive after the snapshot do not appear by themselves: the header shows "N new", and a click on it takes a new snapshot.

### Search

13. A search field at the top, "Search by name".
    Typing sends the text as `title` in the list query (slice 02), debounced, through the hook's filter argument.
    `useSessionPages` in `packages/ui/src/modules/sessions/api/queries.ts` builds the query; extend the filter it accepts.
14. While a search is active the list is flat: no sections, no folded runs, newest activity first.
    No result shows "No session matches …".
15. The search also returns pinned and recent Sessions; show them, since the user asked for them by name.

### The header

16. The agent's avatar and name, then "N more sessions · M running".

## Acceptance criteria

- [ ] A click on "N more" opens the list beside the tree; Escape closes it.
- [ ] Opening the list of a sleeping agent wakes it; the record's rows show at once and the agent's list replaces them.
- [ ] Folding, unfolding and scrolling the tree never wake an agent; only opening a "more" list or a Session does.
- [ ] The list holds no Session that the group shows as pinned or recent.
- [ ] The runs of one schedule show as one row with their count, and unfold on a click.
- [ ] A Session that arrives while the list is open does not move the rows; "N new" appears instead.
- [ ] Typing in the search field keeps only the Sessions whose name contains the text, with no regard to case.
- [ ] The search finds a Session older than 90 days that the record no longer holds.
- [ ] A row can be pinned from the list, and it then shows under the agent in the tree.

## Smoke test

```sh
mise run //packages/ui:check
mise run //packages/ui:test
mise run check:comment-types
```

Then, on the local cluster, after `mise run cluster:build` for the UI and the agents, and a hard reload of the tab, with the tree on:

1. Let an agent with a schedule and more than three chats go to sleep.
2. Click its "N more" line.
   Rows show at once, the agent wakes, and the list settles.
3. Find the schedule's row with "N runs" and unfold it.
4. Type part of an old chat's name: only matches stay.
5. Pin one result: it appears under the agent in the tree.
6. Leave the list open while a schedule fires: the rows stay still and "1 new" appears.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
