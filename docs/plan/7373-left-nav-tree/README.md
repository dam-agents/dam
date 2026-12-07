# UI - Internal feature prototype: one tree of agents and sessions in the left nav

> Working plan — temporary, committed on the feature branch.
> Deleted once the feature ships.

**Issue:** https://github.com/dam-agents/dam/issues/7373

## Goal

The left nav has two lists today, Agents and Sessions.
Users find it hard to switch between sessions and agents, and hard to come back to them.

This feature adds a second left nav, the **tree**, behind an Internal Feature.
In the tree each agent is a group.
A group shows the agent's pinned sessions in the user's own order, then the last three sessions the user wrote in, then an "N more" line.
Nothing in the tree moves by itself: an agent's turn changes a mark or a count, never the order.

The team turns the tree on for themselves and uses it on real work.
Today's nav stays the default and must not change for anyone who leaves the switch off.

Prototype: https://claude.ai/artifact/1QZiitjTfND4EQUKjGiN8F

## Approach

### The switch

A new Internal Feature, `nav-tree`, decides which nav the sidebar shows.
Off: the sidebar renders today's Agents, Shared with me and Sessions sections, with no change.
On: the sidebar renders the tree in their place.
[features](../../architecture/features.md) says how a feature is added.

### Where the rows come from

The rule that shapes the design: **the tree never wakes a sleeping agent** ([home-feed](../../architecture/home-feed.md)).
So for agents the user owns, every row, mark and count comes from the attention record.

Two facts are missing from the record today, so they are added from the runtime up:

- **failed**: the Session's last turn ended with an error.
- **the time of each person's last prompt** in a Session.

They flow the way `working` flows today: the runtime's session list, then the session watcher, then the attention record, then the UI.

One new api-server read, `attention.treeForOwner`, returns for each owned agent the three recent rows and the counts for the "N more" line.
The api-server computes them, because the client's copy of the record is capped and ordered by activity.

Pinned rows keep coming from `sessionPins.list`, which gains a position for each pin.

Two parts of the tree read the agent's own session list, and that wakes the agent:

- the **"more" list**, when the user opens it;
- a **Shared Agent's group**, when an Agent Editor unfolds it, because the attention record holds only the owner's rows ([agent-editors](../../architecture/agent-editors.md)).

### Contracts pinned for all sub-issues

Runtime session, in `packages/agent-runtime-api/src/modules/sessions/schemas.ts`:

```ts
// added to sessionSchema, both optional so an older runtime still parses
failed: z.boolean().optional(),
lastPrompts: z.array(z.object({ sub: z.string().min(1), at: z.string() })).optional(),

// added to sessionListInputSchema
title: z.string().trim().min(1).max(SESSION_TITLE_MAX_LENGTH).optional(),
```

`lastPrompts` holds one entry for each person who sent a prompt in the Session, with the time of their last one.
`title` keeps the Sessions whose shown title contains the text, with no regard to case.

Attention record, in `packages/api-server-api/src/modules/attention/types.ts`:

```ts
// added to AttentionItem
failed: boolean;
promptedAt: string | null; // the owner's last prompt in this Session

export interface AttentionTreeCounts {
  total: number;   // rows behind "N more"
  unread: number;  // of those, unread and written in by the owner
  failed: number;  // of those, failed, not seen since, and written in by the owner
  working: number; // of those, working, any type
}

export interface AttentionTreeAgent {
  agentId: string;
  recent: AttentionItem[]; // at most three
  more: AttentionTreeCounts;
}

// added to AttentionService
treeForOwner(): Promise<AttentionTreeAgent[]>;
```

Session pins, in `packages/api-server-api/src/modules/session-pins/`:

```ts
// added to SessionPin
position: number; // the pin's rank among the user's pins of the same agent, from 0

// added to SessionPinsService and the router
setOrder(input: { agentId: string; sessionIds: string[] }): Promise<void>;
```

`sessionPins.list` keeps its order of today, newest activity first, because today's Pinned section reads it.
The tree sorts by `position` itself.

## Sub-issues

| #   | Title                                                                | Scope                                                                          | Depends on |
| --- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------- |
| 01  | A Session reports failed and each person's last prompt time          | agent-runtime: store failed, derive last prompt times, return both in the list | —          |
| 02  | Search the session list by name                                      | agent-runtime: a `title` query on the session list                             | —          |
| 03  | The attention record carries failed and the owner's last prompt time | api-server: two columns, the watcher, the contract, the `treeForOwner` read    | 01         |
| 04  | Pins keep the user's order inside each agent                         | api-server: a position for each pin and a `setOrder` call                      | —          |
| 05  | The tree behind an Internal Feature                                  | UI: the switch, agent groups, fold, the + icon, pinned rows, marks, row menu   | 03, 04     |
| 06  | Three recent rows and the counts                                     | UI: recent rows, the "N more" line, the folded agent's line and badge          | 05         |
| 07  | The "more" list                                                      | UI: the list beside the tree, wake, folded schedule runs, search by name       | 02, 06     |
| 08  | Reorder pinned rows                                                  | UI: drag and keyboard, inside one agent                                        | 04, 05     |
| 09  | Shared Agents and the collapsed sidebar                              | UI: a Shared Agent's group, one Agents flyout with the badge                   | 06         |
| 10  | Docs and profiles                                                    | architecture pages, glossary, Design Desk and Quality Inspector profiles       | 01–09      |

```mermaid
graph LR
  01 --> 03
  03 --> 05
  04 --> 05
  05 --> 06
  02 --> 07
  06 --> 07
  04 --> 08
  05 --> 08
  06 --> 09
  07 --> 10
  08 --> 10
  09 --> 10
```

## Conventions & glossary

### Decisions every sub-issue assumes

These were decided with the person who asked for the feature.
Do not reopen them while implementing.

- **Four states**: read, unread, working, failed.
  There is no "needs approval" state.
  A row shows working while an approval waits, and the bell stays the place for approvals.
- **Mark order** on one row: failed, then working, then unread, then read.
- **Failed** means the last turn ended with an error.
  A turn the user cancelled is not failed.
  The mark clears when the next turn starts, not when the user opens the Session.
- **Recent rows** are the Sessions where the viewer sent at least one prompt, newest prompt first, at most three, pinned Sessions excluded.
  The type does not matter: a Slack or scheduled Session shows once the viewer replies in it, and never before.
  The open Session shows as an extra row when it is neither pinned nor recent.
- **Counts** on the "N more" line and on a folded agent's badge: unread and failed count only for Sessions the viewer wrote in.
  A failed Session stops counting once the viewer opens it, while its mark stays.
- **Pins**: a new pin lands at the bottom of its agent's pinned rows.
  The user reorders inside one agent only.
  The cap of 200 pins for each user stays.
- **A click on the agent's name folds the group.**
  A + icon on the agent starts a new session.
  In the tree there is no agent view, no "All agents" button, no cross-agent Sessions list and no type or state filter.
- **A row is one line**: the mark, the title, the ⋯ menu.
  The time shows on hover.
  The row menu is Pin or Unpin, Rename, Export telemetry (when telemetry is on) and Delete.
  The tree does not show spend, the draft marker, the background-work dots or the agent's name on a row.
- **A Shared Agent's group** starts folded with no badge.
  Unfolded, it shows working and failed marks and never unread marks.
- **Temporary agents** stay out of the sidebar, as today.
- **Fold state** lives in the browser, for each user.

### Out of scope

- Generated session names: a separate issue and a separate Internal Feature.
- Pin and Rename in the chat header, and keyboard jumps to a pinned row.
- A pull request badge on a row.
- Phone width: the mobile drawer shows the tree because it reuses the sidebar's content, but nothing is tuned for it.
- Any change to today's nav, its e2e specs or its Quality Inspector journeys.

### Terms

- **Session**, **Sender**, **Session Starter**, **Agent Editor**, **Shared Agent**, **Internal Feature**: as [`docs/ubiquitous-language.md`](../../ubiquitous-language.md) defines them.
- **The tree**: the new left nav of this plan.
- **Group**: one agent's part of the tree.
- **Recent rows**, **"N more" line**, **"more" list**: the parts of a group below the pinned rows.

### Engineering rules

- Server-side TypeScript: apply `/typescript-engineering`.
  New code keeps the module's three layers (services, domain, infrastructure), and a contract change goes into the `-api` package first.
- UI: apply `/react-ui-engineering`.
  The tree is a new domain module, `packages/ui/src/modules/nav-tree/`.
  Server data lives in the query cache, fold state is a browser preference, and an open menu or list is local state.
- Comments: follow [`docs/guidelines/comment-guidelines.md`](../../guidelines/comment-guidelines.md), and run `mise run check:comment-types` after each change.
- Never hardcode the brand; never invoke `pnpm`, `go` or `kubectl` directly: use `mise run`.
- Do not add tests unless a sub-issue names one as the exception.
  Update an existing test only where the change breaks it.

## Whole-feature smoke test

On the local cluster ([`cluster-ops`](../../../.agents/skills/cluster-ops/SKILL.md)), after `mise run cluster:build` for the api-server, the UI and the agents:

1. Open the Internal features page and turn on the tree.
   The sidebar shows one group for each agent, and no Sessions section.
2. Turn the switch off and on again.
   Today's nav comes back unchanged, then the tree.
3. In one agent, start four chats and send a prompt in each.
   The three newest show under the agent, in the order of the prompts, and the line below says "1 more".
4. Wait for the fourth, hidden chat to finish.
   The line says "1 more · 1 unread", and no row moved.
5. Pin two sessions, then drag the second above the first.
   Reload the page: the order holds.
6. Make a turn fail, for example with a model the provider refuses.
   The row shows "!".
   Open the Session: the mark stays.
   Send a new prompt: the mark becomes the working ring.
7. Let the agent sleep.
   The tree still shows its rows and the agent stays asleep.
   Open its "more" list: the agent wakes, and the list fills.
   Search for part of a session's name: the list keeps only the matches.
8. Fold the agent.
   One line shows the pinned count and what is unread, failed or working, and the avatar carries a badge.
9. Collapse the sidebar.
   One Agents flyout opens the tree.
10. As a second user who is an editor of a Shared Agent, unfold that agent under Shared with me.
    The agent wakes, and the group shows that user's own recent rows, with no unread marks.

## Delivery

Each sub-issue is one atomic commit.
The whole feature lands as a single PR for https://github.com/dam-agents/dam/issues/7373.
