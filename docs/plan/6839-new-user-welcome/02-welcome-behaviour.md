# 02 — The welcome opens on the first landing

**Depends on:** 01-welcome-seen-mark
**Part of:** A welcome for new users — see [README](./README.md)

## Context

This slice makes the welcome work, end to end, with plain visuals.
The first landing into the assistant's chat now also happens when the welcome is unseen.
When it lands that way, the welcome modal opens over the chat, with three steps, or two without the shared CurveBender.
The provider prompt, the avatar celebration and the greeting wait until it closes.
Closing it calls `assistants.markWelcomed` from slice 01.
The illustration bands are plain light blocks here; slice 03 makes the welcome look like the Figma frames.
The README has the audience rule, the overlay order, the Figma node IDs and every decision; this file has the copy and the code seams.
Apply the `/react-ui-engineering` skill.

## Before you write UI

Pull the three modal frames from Figma (`DAM-JAM`, key `93lUWAALRL6P1oqt79jciK`) with the remote Figma MCP (`get_screenshot`, and `get_design_context` for the structure), and keep them in context while you write the component: step 1 `6477:2262`, step 2 `6477:2372`, step 3 `6477:2458`.
This slice takes the structure, the order and the copy from them; slice 03 takes the sizes, colours and art.

## The copy

Write it word for word, with the typographic apostrophe (’) where the frames use it.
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
- Link row: What can’t I use CurveBender models for?
- Buttons: Back, Next

**Step 3** (step 2 of 2 on the two-step variant)

- Title: Let’s set up your first AI teammate
- Body: {assistant} is your personal assistant.
  It learns your role, your projects, and what matters in your daily work so it can pick up tasks you hand off.
- Buttons: Back, Let’s go!

## Implementation plan

1. **Landing rule** (`packages/ui/src/modules/agents/lib/assistant-landing.ts`).
   Give `landingAssistantId` a `welcomed: boolean | undefined` input.
   It lands when the assistant is unused **or** `welcomed === false`; every other condition stays.
   Add `welcome: boolean` to the "lands" answer: true when it lands and `welcomed === false`.
   Update the function's typed comment.
   In `packages/ui/src/modules/agents/hooks/use-land-in-assistant-chat.ts`, pass `state?.welcomed`, and when the answer says `welcome`, open the welcome through the store right after `selectAgent`.
   Update that hook's typed comment too: it now also lands a person whose welcome is unseen.
   Update the existing cases in `packages/ui/src/__tests__/unit/assistant-landing.test.ts` for the new input; add no new test.
2. **Store** (`packages/ui/src/modules/agents/store.ts`).
   Add `assistantWelcomeOpen: boolean` (default `false`), `openAssistantWelcome()` and `closeAssistantWelcome()`, beside the landing fields.
   The flag lives for the page load only; the record decides whether a later landing opens the welcome again.
3. **Mutation** (`packages/ui/src/modules/assistants/api/`).
   Add a hook that calls `trpc.assistants.markWelcomed` and sets `welcomed: true` in the `assistants.state` query cache at once.
   Give the mutation `meta: { suppressErrorToast: true }`: without it, `packages/ui/src/query-client.ts` shows an error toast for every failed mutation.
   A failed write then shows nothing: the welcome is closed for this page load, and the next landing opens it again.
4. **One hook for "the welcome is open"** (`packages/ui/src/modules/assistants/hooks/`).
   Add `useAssistantWelcome(agentId)`, which both `chat-view.tsx` and the welcome use.
   It returns:
   - `open`: the store flag is set and `agentId` is the assistant (`useAssistantChat`);
   - `ready`: the assistant's provider list has answered or has failed (`useProviderConnections(agentId)` in `packages/ui/src/modules/sessions/api/session-pair.ts` returns `loaded` and `failed`; its queries do not retry, so `loaded` alone can stay false for good);
   - `withCurveBender`: `sharedCurveBender(owned)` (`packages/ui/src/modules/sessions/lib/curve-bender.ts`) found the shared Connection; a failed list counts as false, which gives the two-step variant.
5. **Modal primitive** (`packages/ui/src/components/modal.tsx`).
   Add an optional `dismissOnBackdrop?: boolean`, default `true`.
   When it is `false`, a click on the backdrop does nothing; Esc still calls `onClose`.
   No other modal changes.
6. **The component**: `AssistantWelcome` in `packages/ui/src/modules/assistants/components/`.
   - **Steps.** Build the list from the brand and `withCurveBender`.
     Render nothing until `ready`, so the step count never jumps from two to three.
   - **Panel.** `Modal` with `size="md"` (560 px) and `dismissOnBackdrop={false}`.
     Keep the primitive's corners, border and shadow.
   - **Illustration band.** In this slice, a plain block with background `#fafaf9` at the frame's height: 166 px on step 1, 316 px on the others.
     Slice 03 puts the art in.
   - **X button.** Top right of the band: `Button` `variant="ghost"` `size="icon-sm"` with Carbon `Close`, `aria-label="Close"`, a tooltip and `data-dialog-close`, as `DialogHeader` does.
     Without `data-dialog-close`, the modal's focus trap puts the first focus on the X and shows its tooltip.
   - **Content.** The counter, the title, the body and, on step 1, the three features as title and text, in the order of the frames.
     Use theme tokens and the app's existing text styles here; slice 03 sets the frame's sizes.
     The title is the dialog's label (`useModalLabelId`).
   - **Step 2 links.** "Settings" links to `routeToPath({ view: "settings", settingsTab: "providers" })` (`packages/ui/src/modules/platform/lib/routes.ts`) and opens in a new tab with `externalLinkProps` (`packages/ui/src/lib/external-link.ts`).
     The link row is one link to `CURVE_BENDER_RESTRICTIONS_URL` (`packages/ui/src/modules/providers/components/curve-bender-restriction.tsx`), in a new tab.
     Neither link closes the welcome.
   - **Footer.** The step dots on the left (`aria-hidden`, since the counter says the same), the buttons on the right, at `Button`'s default size: "Next" (primary) on step 1; "Back" (secondary or outline, as the app's other modals pair them) and "Next" on the middle step; "Back" and "Let’s go!"
     (primary) on the last.
   - **Close.** X, Esc and "Let’s go!"
     each call the mutation and close the welcome in the store.
     "Let’s go!"
     does nothing else: the person is already in the assistant's chat, and the cursor stays where it is.
7. **Mount and gate** (`packages/ui/src/modules/sessions/views/chat-view.tsx`).
   Call `useAssistantWelcome` once.
   Render `AssistantWelcome` when `open` is true.
   While `open` is true:
   - the provider prompt stays closed: `providerPromptOpen` becomes false, and it opens by itself after the welcome closes if the assistant still holds no provider;
   - the avatar celebration waits: add the welcome to `AssistantUnlockCelebration`'s `covered`;
   - the greeting and its ideas wait: do not render `AssistantGreeting`.
     Keep the edits to `chat-view.tsx` small; put the logic in the welcome's own module.
8. **Architecture page** ([`docs/architecture/assistant.md`](../../architecture/assistant.md)).
   - Add `### The welcome` under "How it works", before "The first chat".
     Say when it opens (the first landing, which now also lands a person whose welcome is unseen; never from a deep link), what it says (three steps, two without the shared CurveBender), what closes it (X, Esc, "Let’s go!", never a click outside; its links open new tabs), what waits for it (provider prompt, celebration, greeting), that the record keeps the close, that the migration marked current users who had used their assistant, and that the onboarding reset replays it.
   - Line 8 ("A person lands in its chat while it has never been used") and line 47 ("From then on the person lands on Home") become false for a person who met the assistant in Slack first: rewrite both so they name the unseen welcome too.
   - In "The first chat", say that the greeting appears once the welcome is closed.
   - In "Starting it over", add that the reset brings the welcome back.
   - Add a guarantee: the welcome opens at most once per onboarding.
   - Update "Last verified".
     Follow the documentation guidelines: no ADR references, one sentence per line.
9. **QA profile** (`.quality-inspector/qi-profile-dam/`).
   - In `scenarios/a-user-meets-their-assistant.md`, add an AC for the welcome before AC-2: the copy of each step, the counter, Back and Next, the Settings link and the help row in new tabs, a click outside doing nothing, and the welcome not coming back after a close.
   - Every AC that lands a person in the assistant's chat and expects the greeting or the celebration at once now meets the welcome first: AC-2, AC-6, AC-7, AC-8, AC-9 and AC-13.
     Add the step that closes the welcome, and say that the greeting and the celebration appear after it.
   - Read `scenarios/get-started-checklist-in-the-sidebar.md` and `scenarios/a-users-full-day-from-login-to-slack.md`: where a first sign-in now meets the welcome, add the step that closes it.
   - In `SKILL.md`, the assistant's entry (around line 130, "A person whose assistant has never been used lands in its chat instead of Home") also lands a person whose welcome is unseen; the celebration and greeting lines around it play after the welcome.
     Add the welcome to that entry.
10. **e2e spec.**
    `packages/e2e/integration/src/tests/smoke/16-assistant.spec.ts` signs in a fresh account and expects the greeting; the welcome now covers it, and its `dismissProviderPrompt` would wait 15 s for a prompt that the welcome holds back.
    Close the welcome with its X in a small helper beside `dismissProviderPrompt`, and call it before `dismissProviderPrompt`.
    The acceptance UI examples open the assistant's chat by URL (`packages/e2e/acceptance/src/drivers/ui/assistant.ts`), which never opens the welcome; confirm that and change nothing there.
11. **Design profile.**
    `.design-desk/dam/PROFILE.md` changes only if this slice gives a `packages/ui` folder another role or moves a screen; it should do neither.

## Acceptance criteria

- [ ] After an onboarding reset, a load at the root URL lands in the assistant's chat and opens the welcome; the chat behind it shows no greeting, no celebration and no provider prompt.
- [ ] A deep link to the assistant's chat never opens the welcome.
- [ ] The copy matches "The copy" above word for word, typographic apostrophes included, with the install's product and assistant names.
- [ ] Back and Next move between steps.
- [ ] X, Esc and "Let’s go!"
  close the welcome and set `welcomed` to true; a click outside the panel does nothing.
- [ ] On open, keyboard focus is on the primary button, not on the X.
- [ ] The Settings link opens Settings › Providers in a new tab, and the help row opens CurveBender's model usage guidance in a new tab; the welcome stays open.
- [ ] After the welcome closes, the greeting appears, then the celebration; where the assistant holds no provider, the provider prompt opens.
- [ ] A reload after the close does not open the welcome; an account whose only Agent is the unused assistant still lands in its chat.
- [ ] With the providers list faked as failed or without the shared CurveBender, the welcome shows two steps, "1 of 2" and "2 of 2"; it never leaves the chat blank.
- [ ] A failed `markWelcomed` shows no toast.
- [ ] `assistant.md`, the QA scenarios and `SKILL.md` describe the welcome; `16-assistant.spec.ts` closes it before the provider-prompt check.
- [ ] `mise run check`, `mise run test` and `mise run check:comment-types` pass.

## Smoke test

1. Run `mise run check` and `mise run test`.
2. Build and deploy the UI to the local cluster (`cluster-ops` skill), or run it against the cluster as the skill describes.
3. In the browser pane at `http://localhost:4444`, signed in as `dev`, walk steps 1–7 and 11 of the README's whole-feature smoke test.
   Ignore how the bands and chips look; slice 03 handles that.
4. If the cluster allows it, run `16-assistant.spec.ts` (`cluster-ops` skill, e2e section).

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
