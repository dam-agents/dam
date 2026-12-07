# 06 — Three recent rows and the counts

**Depends on:** 05-tree-behind-internal-feature
**Part of:** the left nav tree — see [README](./README.md)

## Context

After slice 05 a group shows only pinned rows.
This slice adds what makes the tree usable without pinning everything: the last three sessions the user wrote in, the "N more" line with its counts, the one-line summary and badge of a folded agent, and the pills that point at unread rows outside the visible part of the panel.

## Implementation plan

Apply the `/react-ui-engineering` skill.
All data comes from `attention.treeForOwner` (slice 03) and `sessionPins.list`; this slice adds no server code.

### Recent rows

1. Below the pinned rows, after a thin divider, render the agent's `recent` rows from the tree query, with the row component of slice 05.
   The divider shows only when both parts have rows.
2. **The open Session**: when the open Session belongs to this agent and is neither pinned nor in `recent`, show it as one extra row at the end of the recent rows.
   The open Session is known from the route (`shownSessionId` in `packages/ui/src/modules/sessions/lib/shown-session.ts` and the selected agent).
   Its row data comes from the agent's loaded session list when the agent is awake, or from the provisional rows (`useProvisionalSessions` in `packages/ui/src/modules/sessions/api/queries.ts`); do not wake an agent for it.
3. **A new session** started with + has no prompt yet, so it is not in `recent`.
   It shows through rule 2 while it is open.
   Once the user sends a prompt, the record's next capture puts it into `recent`.
4. **Order**: the server orders `recent` by the owner's last prompt.
   Do not sort it again in the client, and never by activity.

### The "N more" line

5. Below the recent rows, one line: "N more", where N is `more.total`.
   - When `more.unread` or `more.failed` is above zero, the line adds them: "4 more · 1 unread", "4 more · 1 failed".
   - When `more.working` is above zero, the line shows the small working dots.
   - When the open Session is shown through rule 2 and is counted in `more`, take it out of N and out of the unread and failed counts.
   - The line shows also at "0 more", so the search of slice 07 stays reachable.
6. In this slice the line is a button with no action.
   Slice 07 opens the "more" list from it.
7. When a count changes, only the text changes.
   A short highlight of the number is fine; no row may move.

### A folded agent

8. A folded group shows one line under its header, in place of its rows: the number of pinned sessions, then what is unread, failed and working, such as "3 pinned · 1 unread · 1 working".
   A click on the line unfolds the group.
9. A folded agent's avatar carries a badge with the number of unread plus failed; when that is zero and something is working, a small working ring.
   An unfolded agent has no badge: its rows say it.
10. **What counts for a folded agent**: every pinned row and every recent row by its own mark, plus `more.unread` and `more.failed`.
    Put this in one pure function in `lib/`, shared by the line, the badge and slice 09's flyout badge.

### The header line of the panel

11. The section label "Agents" carries a short total on its right: pinned sessions and unread, such as "8 pinned · 2 unread".

### Unread pills

12. When a row with an unread or failed mark, or a folded agent with a badge, is scrolled out of the visible part of the scroll box, show a small pill at that edge: "↑ 2 unread" or "↓ 1 unread".
    A click scrolls the nearest such row into view.
    Recompute on scroll, on resize and when the tree data changes.

## Acceptance criteria

- [ ] An agent shows at most three recent rows, in the order of the user's own last prompts.
- [ ] Sending a prompt in a chat moves that chat to the top of the three; an agent's reply moves nothing.
- [ ] A Slack or scheduled Session the user never replied in is not among the recent rows.
- [ ] A Slack or scheduled Session shows among the recent rows after the user replies in it from the browser.
- [ ] A pinned Session is never also a recent row.
- [ ] The open Session shows as an extra row when it is neither pinned nor recent, and leaves when the user opens another.
- [ ] The "N more" line shows unread and failed counts only for Sessions the user wrote in.
- [ ] A scheduled run that finishes changes N at most, and adds no unread count.
- [ ] A folded agent shows the summary line and the badge; an unfolded one shows neither.
- [ ] No row changes its place when an agent's turn starts, ends or fails.
- [ ] The pills show only while a marked row is outside the visible part of the panel.

## Smoke test

```sh
mise run //packages/ui:check
mise run //packages/ui:test
mise run check:comment-types
```

Then, on the local cluster, after `mise run cluster:build ui` and a hard reload of the tab, with the tree on:

1. Start four chats in one agent, one prompt each.
   Three show, newest prompt first, and the line says "1 more".
2. Wait until the hidden chat finishes: the line says "1 more · 1 unread".
3. Let a schedule of that agent run: N grows by one, and no unread is added.
4. Reply in the scheduled Session from the browser: it becomes the first recent row.
5. Fold the agent: the line and the badge match what the rows showed.
6. With many agents unfolded, scroll until an unread row leaves the panel: a pill shows at that edge and brings it back.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
