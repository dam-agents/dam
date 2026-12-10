# Rename the bell's list to Notifications

> Working plan — temporary, committed on the feature branch.
> Deleted once the feature ships.

**Issue:** https://github.com/dam-agents/dam/issues/6864

## Goal

The bell in the top-right corner of every page opens a drawer called Approvals.
The drawer holds more than approvals: an agent's questions to its owner, provider outage alerts, default-model notices, cost review offers and security check findings.
The name tells a user that the drawer holds only requests that wait for a yes or no, so a user who looks for an alert or a review result has no reason to open it.

After this change, the bell's tooltip, the drawer's title and its empty state call the list Notifications.
The "Deny all" link in the drawer's header shows what it acts on, because the drawer now holds cards that nobody can deny.

## Approach

This is a copy change in the web UI and in the pages that describe it.
No server code, wire contract or data changes.
The drawer and its cards are described in [`docs/architecture/home-feed.md`](../../architecture/home-feed.md).

The glossary rule holds: copy follows the glossary, and code keeps its own names.
These names stay as they are:

- Components and files: `ApprovalsBellButton`, `ApprovalsDrawer`, `approvals-panel.tsx`, `approvals-bell-button.tsx`.
- Store fields, such as `approvalsOpen`.
- Test IDs: `side-panel-tab-approvals`, `side-panel-badge-approvals`, `deny-all-approvals`.
- Command palette IDs: `approvals:panel`, `approvals:deny-all`.

### Copy

| Where                                                       | Today                                                                              | After                                                                                                                                    |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Bell tooltip and accessible name                            | `Approvals` / `Approvals, N need you`                                              | `Notifications` / `Notifications, N need you`                                                                                            |
| Drawer title and drawer label                               | `Approvals`                                                                        | `Notifications` (the close button reads "Close notifications" with no extra change, because `SideDrawerHeader` builds it from the title) |
| Drawer empty state                                          | `No approvals waiting.`                                                            | `Nothing needs you right now.`                                                                                                           |
| Deny all link in the drawer header                          | `Deny all`                                                                         | `Deny N requests` (`Deny 1 request` for one); see [The Deny all link](#the-deny-all-link)                                                |
| Hide hints on cards                                         | `Hides this from Approvals. …` (3 places) and `Hides this from Home. …` (6 places) | `Hides this from Notifications. …`, the rest of each sentence unchanged                                                                  |
| Experimental features row for network approvals in the chat | `… Without it, approvals wait in the approvals list and in notifications.`         | `… Without it, approvals wait in Notifications, behind the bell.`                                                                        |
| Command palette                                             | `approvals: open panel` / `approvals: close panel`                                 | `notifications: open panel` / `notifications: close panel`, with the keyword `approvals` so the old search still finds it                |

These stay:

- The Home banner `N approvals waiting`: it counts approvals only.
- The palette command `approvals: deny all`: it acts on approvals only.
- The security check hint `Hides this alert. …`.
- The Deny all controls in the chat: `N more approvals waiting · Deny all` on the network prompt and `Deny all N` on the tool prompt.
  The text beside each one already shows its scope.
- The Slack command `/dam approvals` and its section heading in the docs: the command lists approvals only.

### The Deny all link

The link stays in the drawer header, at the same place and with the same look.
Only its label and its tooltip change.

1. The person opens the bell and reads `Deny N requests` in the header.
2. The person clicks it, and the existing confirmation asks `Deny N requests?`.
3. The person clicks `Deny N`, and each waiting request is denied once.

```mermaid
flowchart LR
  A[Drawer open] -->|N = 0| H[Link hidden]
  A -->|N ≥ 1| L["Deny N requests"]
  L -->|click| C["Confirmation: Deny N requests?"]
  C -->|Cancel| A
  C -->|Deny N| D[Each request denied once]
  D --> A
```

- **Count:** N is `deniableApprovalIds(view.pending).length`, the same count that the confirmation shows.
  Spend-limit approvals are not in it.
  N updates while the drawer is open, as approvals arrive or get answered.
- **Words:** `Deny N requests`, and `Deny 1 request` for one.
  The approval cards already count their members as `N requests`, and the confirmation says `Deny N requests?`, so the label, the cards and the confirmation use one word.
- **States:**
  - N = 0: the link is hidden, as today.
  - N ≥ 1: the link shows.
  - While the deny runs: the link is disabled, as today, and its label does not change.
  - Error: unchanged.
    This plan does not change how `useDenyApprovals` handles a failed batch.
- **Tooltip:** `Denies each waiting request once. Spend limits stay. Nothing is remembered, so an agent asks again if it tries again.`
- **Phone width:** the drawer fills the screen.
  `Deny 999 requests` fits beside the title and the close button in the 52 px header.
- **Look:** the link keeps `variant="link"` and `data-testid="deny-all-approvals"`.
  The design rule that a destructive action is red is out of scope here.

Designs that were compared and turned down:

- **Rename only (`Deny all`):** under the title "Notifications", the word "all" reads as every card.
  Only the tooltip and the confirmation show the scope.
- **`Deny all approvals`:** it claims too much, because spend-limit approvals stay.
- **A row above the approval cards (`N approvals waiting · Deny all`):** it adds a new element to the drawer, and no Figma frame shows one.
  Reconsider it if a Figma frame for the Notifications drawer shows sections.
- **No Deny all in the drawer:** one agent's flood to many hosts makes many groups, and each group needs its own answer.

### Surfaces

- **Web UI:** the changes above.
- **`dam` CLI, Telegram, and what an agent writes in issues and pull requests:** no change.
- **Slack:** no change to what a person sees.
  One sentence in `slack-owner-requests.md` compares `/dam approvals` with "the web's approvals list"; it now names Notifications.

## Where this plan differs from the issue

- The issue names the bell's tooltip, the drawer's title and its empty state.
  The plan also changes the hide hints, the Experimental features row, the palette command, the Deny all label, the docs, the glossary and the QA and design profiles, so no copy keeps the old name.
- Six hide hints say "Hides this from Home."
  although the cards no longer show on Home.
  They move to "Hides this from Notifications."
  with the three that say "Approvals".
- The empty state is `Nothing needs you right now.`, not a word swap of `No approvals waiting.`
- The issue's open questions:
  - "notifications" in the Experimental features row meant the toast.
    The new sentence drops it.
  - Deny all stays in the header, and its label names its count and its unit.
  - The Slack command `/dam approvals` stays.
    The docs that call the web list "approvals" change.
- Code names and test IDs keep the old name.
- "Notifications" was turned down once, in #3374, because it read as passive information that a person can ignore.
  The same designer now proposes it in #6864, and Petr accepted it.

## Conventions & glossary

- Apply `/react-ui-engineering` to the UI changes.
- Follow [`docs/guidelines/comment-guidelines.md`](../../guidelines/comment-guidelines.md) for the two comments that change, and run `mise run check:comment-types`.
- In Markdown, put each sentence on its own line; `mise run fix:markdown` applies it.
- **Notifications:** the list behind the bell.
  It holds approvals and every other card that needs the user.
  It is a word users read; the code keeps the name "approvals" for it.
- **Approval:** one request that waits for a yes or no.
  The word stays wherever the copy means approvals only.

## Whole-feature smoke test

The feature is one sub-issue, so its smoke test in [01](./01-rename-to-notifications.md) is the whole-feature smoke test.

## Delivery

The sub-issue is one atomic commit.
The whole feature lands as a single PR for https://github.com/dam-agents/dam/issues/6864.
The PR carries screenshots of the bell, the drawer with cards, the drawer when empty and the Deny all confirmation.
