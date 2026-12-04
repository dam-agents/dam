# 02 — The welcome opens on the first landing

**Depends on:** 01-welcome-seen-mark
**Part of:** A welcome for new users — see [README](./README.md)

## Context

This slice builds what the person sees.
The first landing into the assistant's chat now also happens when the welcome is unseen.
When it lands that way, the welcome modal opens over the chat, with three steps, or two without the shared CurveBender.
The provider prompt, the avatar celebration and the greeting wait until it closes.
Closing it calls `assistants.markWelcomed` from slice 01.
The README has the audience rule, the overlay order, the Figma node IDs and every decision; this file has the copy and the code seams.
Apply the `/react-ui-engineering` skill.

## Before you write UI

Pull the three modal frames and the three illustration bands from Figma (`DAM-JAM`, key `93lUWAALRL6P1oqt79jciK`) with `get_design_context` and `get_screenshot`, and keep them in context while you write the component:

- step 1: modal `6477:2262`, band `6477:2263`;
- step 2: modal `6477:2372`, band `6477:2373`;
- step 3: modal `6477:2458`, band `6477:2459`;
- the full-screen frames `6089:2310`, `6089:2579`, `6089:2802` show the modal over the assistant's empty chat.

Never measure a size from a screenshot.
Where a shared primitive exists (`Modal`, `Button`, theme tokens), it wins over the frame, even when the frame differs by a pixel or two.
The frame gives the values for the parts with no primitive: the illustration bands, the feature rows and their icon chips, the step dots, the link row, and the text sizes.

## The copy

Write it word for word.
`{product}` is `getBrand().name` and `{assistant}` is `getBrand().assistantName` (`packages/ui/src/brand.ts`).
The counter reads "N of 3", or "N of 2" on the two-step variant.

**Step 1** (both variants)

- Title: Build AI teammates without code!
- Body: Talk to {product} in natural language to create custom AI agents that learn how you work.
- Feature: **Agents in Slack DMs and team channels** — Slack agents watch channels, answer questions, triage issues, schedule meetings, and organize team knowledge.
- Feature: **Safe, secure, private** — Each agent remembers and maintains separate files, skills, and tools.
  Your credentials stay private.
- Feature: **Works on a schedule** — Automate daily or weekly tasks that will run with your laptop closed.
- Button: Next

**Step 2** (only where the shared CurveBender exists)

- Title: {product} is free to use with IBM-hosted open-source models in CurveBender
- Body: No bill for you or your manager, no token limits, and no API key needed.
  Change providers in \[Settings\].
- Link row: What can't I use CurveBender models for?
- Buttons: Back, Next

**Step 3** (step 2 of 2 on the two-step variant)

- Title: Let's set up your first AI teammate
- Body: {assistant} is your personal assistant.
  It learns your role, your projects, and what matters in your daily work so it can pick up tasks you hand off.
- Buttons: Back, Let's go!

## Implementation plan

1. **Landing rule** (`packages/ui/src/modules/agents/lib/assistant-landing.ts`).
   Give `landingAssistantId` a `welcomed: boolean | undefined` input.
   It lands when the assistant is unused **or** `welcomed === false`; every other condition stays.
   Add `welcome: boolean` to the "lands" answer: true when it lands and `welcomed === false`.
   Update the function's typed comment.
   In `packages/ui/src/modules/agents/hooks/use-land-in-assistant-chat.ts`, pass `state?.welcomed`, and when the answer says `welcome`, open the welcome through the store right after `selectAgent`.
   Update the existing cases in `packages/ui/src/__tests__/unit/assistant-landing.test.ts` for the new input; add no new test.
2. **Store** (`packages/ui/src/modules/agents/store.ts`).
   Add `assistantWelcomeOpen: boolean` (default `false`), `openAssistantWelcome()` and `closeAssistantWelcome()`, beside the landing fields.
   The welcome lives for the page load only; the record decides whether a later landing opens it again.
3. **Mutation** (`packages/ui/src/modules/assistants/api/`).
   Add a hook that calls `trpc.assistants.markWelcomed` and sets `welcomed: true` in the `assistants.state` query cache at once.
   A failed write shows nothing: the welcome is closed for this page load, and the next landing opens it again.
4. **Modal primitive** (`packages/ui/src/components/modal.tsx`).
   Add an optional `dismissOnBackdrop?: boolean`, default `true`.
   When it is `false`, a click on the backdrop does nothing; Esc still calls `onClose`.
   No other modal changes.
5. **The component**: `AssistantWelcome` in `packages/ui/src/modules/assistants/components/`.
   - **Steps.** Build the list from the brand and from whether the shared CurveBender exists: `sharedCurveBender(useProviderConnections(assistantId).owned)` (`packages/ui/src/modules/sessions/lib/curve-bender.ts`, `packages/ui/src/modules/sessions/api/session-pair.ts`).
     Render nothing until the providers have loaded, so the step count never jumps from two to three.
   - **Panel.** `Modal` with `size="md"` (560 px) and `dismissOnBackdrop={false}`.
     On desktop, every step has the frame's height (681 px) through `heightClass`, so the buttons stay in place as the person clicks through.
     The panel keeps the primitive's corners, border and shadow.
   - **Illustration band.** Full width; 166 px high on step 1 and 316 px on the others, from the frames.
     Its background `#fafaf9` is part of the art and stays light in the dark theme.
     Export each band frame from Figma as one SVG file, without its Close layer (`6477:2302`, `6477:2384`, `6477:2495`), because the X is a real button.
     Ship the files the way the UI already ships SVG art (see `packages/ui/public/icons/`), keep each SVG's root width and height, and give the image an empty `alt`.
   - **X button.** Top right of the band, 16 px from the top and right edges, as in the frames: `Button` `variant="ghost"` `size="icon-sm"` with Carbon `Close`, `aria-label="Close"` and a tooltip, as `DialogHeader` does.
     The band is light in both themes, so give the X a fixed dark ink there, not the theme's foreground.
   - **Content.** Text sizes from the frames: counter 13 px medium, muted; title 26 px semibold; body 15 px, muted; feature title 15 px semibold; feature body 14 px, muted; line height 1.45.
     Colours are theme tokens, never the frame's hex values.
     The title is the dialog's label (`useModalLabelId`).
   - **Feature rows** (step 1).
     40 px icon chip with 10 px corners, 14 px gap to the text.
     Chip 1: card background with a border, `SlackColorIcon` (`packages/ui/src/components/brand-icons.tsx`) at 20 px.
     Chip 2: fill `#DE9950`, Carbon `Security` at 20 px, white.
     Chip 3: fill `#5B76D2`, Carbon `EventSchedule` at 20 px, white.
     The two fills are the avatar palette's orange and blue (`packages/api-server-api/src/modules/agents/avatar/svg.ts`).
   - **Step 2 links.** "Settings" is the app's inline link to `routeToPath({ view: "settings", settingsTab: "providers" })` and opens in a new tab with `externalLinkProps` (`packages/ui/src/lib/external-link.ts`).
     The link row is one link to `CURVE_BENDER_RESTRICTIONS_URL` (`packages/ui/src/modules/providers/components/curve-bender-restriction.tsx`) in a new tab: a bordered row with 8 px corners, a 32 px chip with Carbon `Help` at 16 px, the label in 15 px semibold, and Carbon `Launch` at 16 px at the end.
     Neither link closes the welcome.
   - **Footer.** Step dots left (active: 22 × 8 px pill; inactive: 8 × 8 px; 6 px gap; 4 px corners; theme tokens; `aria-hidden`, since the counter says the same).
     Buttons right, `Button` at its default size: "Next" (primary) on step 1; "Back" (secondary or outline, as the app's other modals pair them) and "Next" on the middle step; "Back" and "Let's go!"
     (primary) on the last.
   - **Close.** X, Esc and "Let's go!"
     each call the mutation and close the welcome in the store.
     "Let's go!"
     does nothing else: the person is already in the assistant's chat, and the cursor stays where it is.
   - **Phones.** Keep the `Modal` primitive's small-screen behaviour (full width minus 16 px gutters, at most 95% of the screen height).
     The band keeps its aspect ratio as it scales with the width.
     The content scrolls inside the panel; the footer stays at the bottom.
6. **Mount and gate** (`packages/ui/src/modules/sessions/views/chat-view.tsx`).
   Render `AssistantWelcome` when `assistantChat` is true and `assistantWelcomeOpen` is set.
   While it is open:
   - the provider prompt stays closed: `providerPromptOpen` becomes false while the welcome is open, and opens by itself after it closes if the assistant still holds no provider;
   - the avatar celebration waits: add the welcome to `AssistantUnlockCelebration`'s `covered`;
   - the greeting and its ideas wait: do not render `AssistantGreeting` while the welcome is open.
     Keep the edits to `chat-view.tsx` small; put the logic in the welcome's own module.
7. **Architecture page** ([`docs/architecture/assistant.md`](../../architecture/assistant.md)).
   Add `### The welcome` under "How it works", before "The first chat".
   Say: when it opens (the first landing, which now also lands a person whose welcome is unseen; never from a deep link), what it says (three steps, two without the shared CurveBender), what closes it (X, Esc, "Let's go!", never a click outside; its links open new tabs), what waits for it (provider prompt, celebration, greeting), that the record keeps the close, that the migration marked current users who had used their assistant, and that the onboarding reset replays it.
   In "The first chat", say that the greeting appears once the welcome is closed.
   In "Starting it over", add that the reset brings the welcome back.
   Add a guarantee: the welcome opens at most once per onboarding.
   Update "Last verified".
   Follow the documentation guidelines: no ADR references, one sentence per line.
8. **QA profile** (`.quality-inspector/qi-profile-dam/`).
   In `scenarios/a-user-meets-their-assistant.md`, add an AC for the welcome before AC-2: the copy of each step, the counter, Back and Next, the Settings link and the help row in new tabs, a click outside doing nothing, and the welcome not coming back after a close.
   Change AC-2 so the person closes the welcome first, and the greeting and the celebration appear after it.
   Read `scenarios/get-started-checklist-in-the-sidebar.md` and `scenarios/a-users-full-day-from-login-to-slack.md`: where a first sign-in now meets the welcome, add the step that closes it.
   In `SKILL.md`, add the welcome to the assistant's entry.
9. **e2e spec.**
   `packages/e2e/integration/src/tests/smoke/16-assistant.spec.ts` signs in a fresh account and expects the greeting; the welcome now covers it.
   Close the welcome with its X before the greeting check, in a small helper beside `dismissProviderPrompt`.
   The acceptance UI examples open the assistant's chat by URL, which never opens the welcome; confirm that and change nothing there.
10. **Design profile.**
    `.design-desk/dam/PROFILE.md` changes only if this slice gives a `packages/ui` folder another role or moves a screen; it should do neither.

## Acceptance criteria

- [ ] After an onboarding reset, a load at the root URL lands in the assistant's chat and opens the welcome; the chat behind it shows no greeting, no celebration and no provider prompt.
- [ ] A deep link to the assistant's chat never opens the welcome.
- [ ] The copy matches "The copy" above word for word, with the install's product and assistant names.
- [ ] Each step matches its Figma frame in layout, text sizes and illustration, with the primitive's values where the README's decisions say so.
- [ ] Back and Next move between steps; the buttons do not move on desktop.
- [ ] X, Esc and "Let's go!"
  close the welcome and set `welcomed` to true; a click outside the panel does nothing.
- [ ] The Settings link opens Settings › Providers in a new tab, and the help row opens CurveBender's model usage guidance in a new tab; the welcome stays open.
- [ ] After the welcome closes, the greeting appears, then the celebration; on an install without the shared CurveBender, the provider prompt opens.
- [ ] A reload after the close does not open the welcome; an account whose only Agent is the unused assistant still lands in its chat.
- [ ] An install without the shared CurveBender shows two steps, "1 of 2" and "2 of 2".
- [ ] In the dark theme the panel is dark, the band stays light, the X reads on the band, and all text has enough contrast.
- [ ] At 375 × 812 the panel fits with 16 px gutters, the band scales, the content scrolls, and the footer stays visible.
- [ ] `assistant.md`, the QA scenario and `SKILL.md` describe the welcome; `16-assistant.spec.ts` closes it.
- [ ] `mise run check`, `mise run test` and `mise run check:comment-types` pass.

## Smoke test

1. Run `mise run check` and `mise run test`.
2. Build and deploy the UI to the local cluster (`cluster-ops` skill), or run it against the cluster as the skill describes.
3. In the browser pane at `http://localhost:4444`, signed in as `dev`, walk steps 1–9 of the README's whole-feature smoke test.
   Check sizes with `getComputedStyle` and `getBoundingClientRect`, never from a screenshot.
4. For the two-step variant, use an install without the shared CurveBender key, or the UI preview harness with the providers query faked so `sharedCurveBender()` finds nothing.
   Check "1 of 2", "2 of 2", and the provider prompt after the close.
5. If the cluster allows it, run `16-assistant.spec.ts` (`cluster-ops` skill, e2e section).

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
