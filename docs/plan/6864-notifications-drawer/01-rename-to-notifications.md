# 01 — Rename the bell's list to Notifications

**Part of:** Rename the bell's list to Notifications — see [README](./README.md)

## Context

This slice is the whole feature.
It changes every place where the web UI, the docs and the profiles call the bell's drawer "Approvals", and it gives the drawer's Deny all link a label that shows its count and its unit.
The README holds the copy table, the Deny all spec and the list of names that stay.

## Implementation plan

Apply the `/react-ui-engineering` skill.
Line numbers are from `main` when the plan was written; find each string by its text.

1. **Bell:** in `packages/ui/src/modules/sessions/components/approvals-bell-button.tsx`, change the label to `Notifications` and `Notifications, N need you`.
   Update its `UNIT_BOUNDARY_DESCRIPTION` (line 18) so it says the button opens the Notifications drawer.
2. **Drawer:** in `packages/ui/src/modules/home/components/approvals-panel.tsx`:
   - Set `label` on `SideDrawer` and `title` on `SideDrawerHeader` to `Notifications`.
   - Set the `EmptyState` text to `Nothing needs you right now.`
   - In `DenyAllButton`, show `denyAllLabel(count)` as the label, where `count` is `deniableApprovalIds(view.pending).length`, and set `title` to the tooltip from the README.
3. **Label helper:** in `packages/ui/src/modules/approvals/lib/deny-all.ts`, add `denyAllLabel(count)` beside `denyAllPrompt`.
   It returns `Deny N requests`, or `Deny 1 request` for one.
   Use one noun rule for the label and the prompt.
4. **Hide hints:** change "Hides this from Approvals."
   and "Hides this from Home."
   to "Hides this from Notifications.", and keep the rest of each sentence:
   - `packages/ui/src/modules/home/components/feed-default-model-card.tsx:56`
   - `packages/ui/src/modules/home/components/feed-owner-question-card.tsx:49`
   - `packages/ui/src/modules/home/lib/outage-alert-copy.ts:35`
   - `packages/ui/src/modules/home/lib/approval-copy.ts`, the six strings in `approvalHideHint` (lines 283–307)
5. **Experimental features row:** in `packages/ui/src/modules/features/lib/feature-rows.ts:41`, end the sentence with "Without it, approvals wait in Notifications, behind the bell."
   Update the matching comment in `packages/ui/src/modules/sessions/components/chat-input-area.tsx:34`.
6. **Command palette:** in `packages/ui/src/modules/command-palette/lib/commands.ts`, change the `approvals:panel` command's prefix to `notifications: ` and add `keywords: ["approvals"]`.
   Keep its `id`, and keep `approvals: deny all`.
7. **Existing tests:** update the assertions that the copy changes break, and add no new tests:
   - `packages/ui/src/__tests__/unit/app-side-panel-buttons.test.ts`: the three `aria-label` values (lines 81, 88, 95) and the scenario name on line 71.
   - `packages/ui/src/__tests__/unit/command-palette-commands.test.ts:241`: `notifications: close panel`.
   - `packages/ui/src/__tests__/unit/release-hidden-features.test.ts:112`: the scenario comment, if it names the approvals list.
   - Run the suite and fix any other assertion on the old copy.
8. **Architecture docs:** bump `Last verified` on each page that you change.
   - `docs/architecture/home-feed.md:9`: the bell opens the Notifications drawer.
   - `docs/architecture/provider-status.md:93` and `:111`: "the Notifications drawer".
   - `docs/architecture/web-search-control.md:57`: "behind the bell, in Notifications".
   - `docs/architecture/slack-owner-requests.md:114`: "the same set as the approvals in the web's Notifications".
     Keep the heading "The approvals list" and the command.
9. **Glossary:** in `docs/ubiquitous-language.md`:
   - Add a `Notifications` row to "Words users read": the list behind the bell, which holds approvals and the other cards that need the user.
   - Change "the approvals bell" in the Cost Review row (line 453) and the Security Check row (line 466) to "Notifications, behind the bell".
   - In the Home row (line 274), say that pending approvals wait in Notifications.
10. **Profiles:**
    - `.quality-inspector/qi-profile-dam/SKILL.md:89` and `:149`: "the approvals bell" becomes "Notifications, behind the bell".
    - `.design-desk/dam/PROFILE.md:65`: "the Notifications bell".
    - `packages/e2e/acceptance/src/drivers/ui/egress.ts:42`: the comment's "approvals list on Home" becomes "Notifications".
11. Run `mise run check:comment-types` and `mise run fix:markdown`.

## Acceptance criteria

- [ ] With no item waiting, the bell's tooltip and accessible name are `Notifications`.
- [ ] With 3 items waiting, they are `Notifications, 3 need you`.
- [ ] The drawer's title is `Notifications`, and its close button's label is `Close notifications`.
- [ ] The empty drawer says `Nothing needs you right now.`
- [ ] With 13 deniable approvals waiting, the header link reads `Deny 13 requests`, and the confirmation it opens says `Deny 13 requests?`.
- [ ] With one deniable approval waiting, the link reads `Deny 1 request`.
- [ ] With only a spend-limit approval waiting, the header shows no Deny link.
- [ ] No hide hint in `packages/ui/src` says "Hides this from Approvals" or "Hides this from Home".
- [ ] The command palette shows `notifications: open panel`, and a search for "approvals" finds it.
- [ ] `git grep -n -i "approvals bell"` finds nothing in `docs/`, `.quality-inspector/` or `.design-desk/`.
- [ ] Test IDs and code names are unchanged.
- [ ] `mise run check` and `mise run test` pass.

## Smoke test

Run `mise run //packages/ui:test` and `mise run check`.

Then bring the app up on the local cluster with the `cluster-ops` skill and open `http://localhost:4444`:

1. With nothing waiting, hover the bell: the tooltip reads `Notifications`.
   Open it: the title reads `Notifications`, the drawer says `Nothing needs you right now.`, and the header has no Deny link.
2. Make an agent ask for a blocked host several times, so approvals wait.
   The bell reads `Notifications, N need you`, and the header link reads `Deny N requests` with the same N as the confirmation.
3. Cancel the confirmation; nothing changes.
   Confirm it; the approval cards go away, and the link goes away.
4. Hover a card's dismiss control: the hint begins "Hides this from Notifications."
5. Open the command palette and type "approvals": `notifications: open panel` is in the list.
6. Narrow the window to phone width: the header shows the title, the link and the close button on one line.

Take screenshots of steps 1, 2 and 3 for the PR.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
