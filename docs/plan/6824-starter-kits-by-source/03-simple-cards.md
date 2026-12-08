# 03 — Simple kit cards

**Depends on:** 02-source-tabs
**Part of:** Starter kits by source — see [README](./README.md)

## Context

A kit card today shows a category tag, a "By …" byline and a tag for each part of the kit: schedules, channels, every connection, a knowledge base, egress, skills and login items.
This slice reduces the card to what the user must act on: the name, the short description and one tag per required connection.
A community card also shows its author below the description, with initials, and links to the author's page.
Figma: cards in `5001:1056` and `5046:1231`; the author in `5477:1723`, `5259:1244`, `5259:1502`.

## Implementation plan

Apply `/react-ui-engineering`.

1. **Tags.**
   In `packages/ui/src/modules/starter-kits/lib/catalog-cards.ts`, replace `kitBadges` with a function that returns one tag per connection requirement that is `required` and not a model provider (start from `connectionRequirements` in `lib/setup.ts`).
   The tag text is `describeAccepts(req.accepts, templateById)`, for example "Slack or Telegram" or "GitHub or GitHub Enterprise".
   The tag icon is the `iconSlug` of the first template that the requirement accepts, as today.
   Channels, schedules, knowledge base, egress, skills and login items get no tag.
   Delete the helpers and constants that nothing uses after this (check `EGRESS_PRESET_LABEL` and `kitEgressPreset`, which the kit page may still use).
2. **The card.**
   In `KitCard` (`components/kit-browser.tsx`), show the name, `tagline ?? description` cut to 2 lines, and the tags, with the spacing and type of the cards in `5001:1056`.
   Remove `KitCategoryTag` from the card: the category heading says it.
   Keep `KitCategoryTag` and `KitPublisher` for the kit page if it still uses them.
3. **The author on a community card.**
   Below the description, show a circle with the author's initials, sized as in `5477:1723` (`ownerInitials` from `packages/ui/src/modules/agents/lib/owner-initials.ts`) and the author's name (`5477:1723`).
   When the publisher has a `url`, the name is a link that opens it in a new tab, underlined, with the `Launch` icon ([icons and tooltips](../../guidelines/code/icons-and-tooltips.md)).
   With no `url`, the name is plain text.
   A team card shows no author and no byline.
4. **The card is no longer one button.**
   A link cannot sit inside a `<button>`.
   Make the card a container and the kit name its one control that opens the kit; stretch that control's hit area over the whole card, and lift the author link above it so that a click on the link opens only the author's page.
   Keep `data-testid="starter-kit-card-${kit.id}"` on the control that opens the kit, and give that control an accessible name that is the kit's name.
   Keep the hover and focus styles of today's card on the container.
5. **Tests that the change breaks or makes pointless.**
   - `packages/ui/src/__tests__/unit/kit-startup-items.test.ts`: delete the `kitBadges` "counts the kit's login items" test.
   - `packages/ui/src/__tests__/unit/kit-publisher.test.ts`: delete the `KitCard` tile-byline tests and the tile cases of `KitPublisher` that no card uses any more; keep the modal-header cases.
6. **Docs and profiles.**
   - `docs/ubiquitous-language.md`, row "Kit Publisher": the team's kits show on the team tab and the kit page keeps the byline; a community card names its author; the kits are no longer "in the same list".
   - `docs/architecture/starter-kits.md`: if it describes the tile byline, change it the same way.
   - `.quality-inspector/qi-profile-dam/SKILL.md` line 62: the kit page says who publishes the kit; a community card names the author and links to their page; a team card names no one.
   - `.design-desk/dam/PROFILE.md` line 28: the same change to "each tile and kit modal saying who publishes the kit".

## Acceptance criteria

- [ ] Code Reviewer shows one tag, "GitHub or GitHub Enterprise", and no Slack tag (its Slack connection is optional).
- [ ] Personal Assistant shows one tag, "Slack or Telegram".
- [ ] LLM Wiki and Plain Wiki show no tags.
- [ ] No card shows a category tag, a schedule, skill, knowledge-base, egress or login-item tag, or a "By {brand}" byline.
- [ ] A community card with a publisher `url` shows the initials and a linked name with the `Launch` icon; the link opens the author's page in a new tab and does not open the kit.
- [ ] A click anywhere else on a card, or Enter on its focused control, opens the kit.
- [ ] The HTML has no interactive element inside another one.
- [ ] `mise run check` and `mise run //packages/ui:test` pass.

## Smoke test

Run `mise run //packages/ui:test` and `mise run check`.
On the local cluster with the curated catalog: open `/starter-kits`, compare the team tab with `5001:1056` and the Community tab with `5046:1231` and `5477:1723`.
Click an author's name, then the rest of the same card; tab through the cards with the keyboard.
