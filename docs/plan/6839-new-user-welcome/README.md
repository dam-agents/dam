# A welcome for new users: what the product is, that it is free, and Dammy

> Working plan — temporary, committed on the feature branch.
> Deleted once the feature ships.

**Issue:** https://github.com/dam-agents/dam/issues/6839

## Goal

User research on 2026-11-19 showed that new users finish onboarding without knowing what the product is, what data they may use, or that it costs them nothing.
They hold back their real work, fear a bill, and set up a paid provider for no reason.

This feature gives a new person a short **welcome** the first time they land in their assistant's chat.
The welcome is a modal with three steps: what the product is and how it differs from a chat assistant, that the shared CurveBender is free and ready, and that the assistant is the next step.
On an install without the shared CurveBender, the welcome has two steps.
Separately, the assistant learns to send a person who asks about data rules to the Terms of Use.

After this feature, a new person can say in their first session what the product is, that it is free, and where the data rules are.

## Approach

Read [`docs/architecture/assistant.md`](../../architecture/assistant.md) first.
The welcome belongs to the assistant's **first open**: the one landing per page load that takes a person from Home to the assistant's chat.
[`docs/architecture/getting-started.md`](../../architecture/getting-started.md) explains the onboarding reset and the avatar unlock celebration, which the welcome must not collide with.

### Who sees the welcome, and when

The landing rule lives in `landingAssistantId` (`packages/ui/src/modules/agents/lib/assistant-landing.ts`), driven by `useLandInAssistantChat`.
Today it lands a person in the assistant's chat when all of these are true:

- the page load arrived at Home;
- the agent list and the assistant's record have loaded, and the record is ready;
- the assistant is in the person's agent list and **has never been used**;
- the person owns no other Agent, or they just reset their onboarding.

This feature changes one condition: the assistant has never been used **or the person has not seen the welcome**.
When the landing lands and the person has not seen the welcome, the welcome opens over the assistant's chat.
The welcome opens only through this landing: a deep link to the assistant's chat, or a visit from the agent list, never opens it.

What this reaches:

- a brand-new account that signs in at the root URL;
- an account that signed in before but never used its assistant;
- a person who met the assistant in Slack first and opens the web app later, because their welcome is still unseen;
- a person after an onboarding reset.

What it does not reach, on purpose or as a known gap:

- current users whose assistant was already used: a migration marks their welcome as seen;
- current users who own other Agents: the existing "owns no other Agent" condition keeps them out;
- a brand-new person whose first act creates an Agent from a starter-kit link (known gap; the agent list lives outside the database on some installs, so a migration cannot see who owns Agents).

### Where "seen" is stored

The assistant's per-person record (`dambledore_provisioned` in `packages/db/src/schema.ts`) gains a `welcomed_at` timestamp.
It is null until the person closes or finishes the welcome.
The onboarding reset clears it, so a reset replays the welcome.
A migration sets it, for every record whose assistant was already used, to the time of that first use.

### The contract (slice 01 implements it, slice 02 calls it)

- `AssistantState` (`packages/api-server-api/src/modules/assistants/types.ts`) gains `welcomed: boolean`: true once the person closed or finished the welcome since their last onboarding reset.
- `assistants.markWelcomed`: a `signedInProcedure` mutation with no input that returns nothing.
  It writes only the caller's own record.
  It is idempotent: a second call keeps the first timestamp.
  A caller with no record gets a no-op.
- `assistants.resetOnboarding` also clears `welcomed_at`.

### What the welcome shows

The source of truth is the Figma file `DAM-JAM` (key `93lUWAALRL6P1oqt79jciK`), section "Quick share out" (node `6089:5323`):

| Step                    | Modal frame | Illustration band         | Full-screen frame |
| ----------------------- | ----------- | ------------------------- | ----------------- |
| 1 — what the product is | `6477:2262` | `6477:2263` (166 px high) | `6089:2310`       |
| 2 — free CurveBender    | `6477:2372` | `6477:2373` (316 px high) | `6089:2579`       |
| 3 — the assistant       | `6477:2458` | `6477:2459` (316 px high) | `6089:2802`       |

The `DAM-DEV` file (key `zNIYydUKN1QLZDYozpQJpn`), page "#6752" (`3426:2`), carries the same frames.
The frame "Welcome · 4" (`6089:3058`) and everything after it in the section belong to #6752, not to this feature.
Slice 02 lists the copy word for word.

### Overlays on the first landing

Three things can appear when a person lands in the assistant's chat.
The welcome comes first, and the others wait until it closes:

- the **"Connect an LLM provider"** prompt, which opens by itself when the assistant holds no provider (installs without the shared CurveBender);
- the **avatar unlock celebration** (`AssistantUnlockCelebration`), which already waits while another dialog covers the chat;
- the assistant's **greeting** and its ideas: in the Figma frames the chat behind the welcome is empty, and the greeting appears only after the welcome closes.

The CurveBender card above the composer (`CurveBenderAlert`) is removed in slice 05, in both wordings and on every agent: design confirmed on the issue that the welcome replaces it.

One hook decides, for both the chat and the welcome, whether the welcome is open and whether it is ready to draw.
The chat holds the other three back while the welcome is open.
The welcome is ready once the assistant's provider list has answered, or has failed: a failure counts as "no shared CurveBender" and gives the two-step variant.
So a failed query never leaves the chat with no welcome, no greeting and no prompt.

### Dammy and the data rules

The data rules live in each install's Terms of Use (Settings › About › Terms of Use).
The assistant's onboarding rules (`ASSISTANT_ONBOARDING_RULES` in `packages/api-server-api/src/modules/assistants/greeting.ts`) and the `dam` skill page `skills/dam/references/personal-assistant.md` gain one rule: point to the Terms of Use, and never state or guess the rules.

## Sub-issues

| #   | Title                                                                        | Scope                                                                                                                                                      | Depends on | Done |
| --- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ---- |
| 01  | [The assistant record remembers the welcome](./01-welcome-seen-mark.md)      | `welcomed_at` column, migration with backfill, `AssistantState.welcomed`, `assistants.markWelcomed`, reset clears it                                       | —          | ✅   |
| 02  | [The welcome opens on the first landing](./02-welcome-behaviour.md)          | landing rule, the welcome's steps, copy, links and close, its two variants, overlays wait, `assistant.md`, QA journey, e2e spec; plain illustration blocks | 01         | ✅   |
| 03  | [The welcome looks like the design](./03-welcome-visual-pass.md)             | the Figma pass: illustrations, icon chips, text sizes, link row, step dots, dark mode, phones and short windows                                            | 02         | ✅   |
| 04  | [Dammy points to the Terms of Use for data questions](./04-terms-pointer.md) | one rule in the onboarding rules and the `dam` skill page, one line in `assistant.md`                                                                      | —          | ✅   |
| 05  | The CurveBender card gives way to the welcome                                | remove `CurveBenderAlert`, `useCurveBender`, `curveBenderNotice` and the picker focus they used; QA AC-13                                                  | 02         | ✅   |

04 is independent and may run before or after the other three.
02 is complete in behaviour and leaves the branch green; 03 changes only how the welcome looks.

## Where this plan differs from the issue

Code Guardian compares the diff with the issue.
Each line below is a deliberate decision, made with the user on 2026-12-04.
The PR's `author-decisions` block repeats them.

| Issue says                                                                                                                                                     | Plan does                                                                                                                                                                                                           | Why                                                                                                                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The copy in "Proposed solution" ("AI teammates, no code needed!", "What can I use CurveBender models for?", "Next, let's set up your personal AI teammate", …) | Ships the copy of the final Figma frames word for word                                                                                                                                                              | A Dec 1 comment on the issue shows the shortened copy; it matches the frames. Sarah's three Figma comments of Nov 30 are older and not applied.                                                                                                                |
| "The wording makes clear that using the models within the guidance is the user's responsibility"                                                               | Step 2 has only the frame's row "What can’t I use CurveBender models for?", which opens CurveBender's guidance in a new tab                                                                                         | The user chose the frame as it is. The design explored inline rules (options A–G) and chose the link-out (option H).                                                                                                                                           |
| Nothing about the legal line                                                                                                                                   | Step 2 does not show the shared line "These models are currently only approved for restricted use cases" (`CurveBenderRestriction`)                                                                                 | The user's decision. Design (Jamie, on the issue, 2026-12-07) says the link row covers the legal questions; the Providers explainer still shows the line.                                                                                                      |
| "New users see when they first enter the app"                                                                                                                  | The welcome opens on the first landing into the assistant's chat, which now also lands a person whose welcome is unseen                                                                                             | Reaches people who met the assistant in Slack first; never covers a deep link; current users are excluded by a backfill. Known gap: a new person whose first act creates an Agent from a starter-kit link.                                                     |
| Three steps                                                                                                                                                    | Two steps (1 and 3, "1 of 2") on an install without the shared CurveBender                                                                                                                                          | Step 2 is only true where the shared CurveBender exists.                                                                                                                                                                                                       |
| "Change provider any time in Settings (linked)"                                                                                                                | The Settings link opens Settings › Providers in a new browser tab, and the welcome stays open                                                                                                                       | The landing happens once per page load; a same-tab link could lose step 3 and the hand-off to the assistant for that visit.                                                                                                                                    |
| "'Let's go!' opens Dammy"                                                                                                                                      | "Let’s go!" closes the welcome, like X; the person is already in the assistant's chat                                                                                                                               | The landing put them there before the welcome opened.                                                                                                                                                                                                          |
| "Closing them with X at any step"                                                                                                                              | X and Esc close the welcome; a click outside the panel does nothing                                                                                                                                                 | A one-time message must not close by accident; Esc stays as the standard keyboard close for a dialog.                                                                                                                                                          |
| "The assistant points there when a user asks about data"                                                                                                       | Adds that rule to the assistant (slice 04); the welcome has no Terms of Use link                                                                                                                                    | Open question 1 answered: nowhere in the flow; the assistant is the pointer.                                                                                                                                                                                   |
| The CurveBender notice "is missed or doesn't land"                                                                                                             | Removes the CurveBender card above the composer, in both wordings ("setup" and "offer") and on every agent (slice 05)                                                                                               | Design replied on the issue on 2026-12-07 that the welcome replaces the card; the user chose to remove the whole card. Current users, who never see the welcome, no longer get the "offer" to try CurveBender.                                                 |
| Open question 2: what a user should know about CurveBender's results and privacy against their own provider                                                    | Not answered                                                                                                                                                                                                        | No design covers it; the user story "what changes if I bring my own key" stays open.                                                                                                                                                                           |
| (No dark or phone frames)                                                                                                                                      | Dark mode: the modal follows the theme, the illustration band stays light. Phones: the `Modal` primitive's small-screen behaviour, the band scales with the width, the text scrolls, the footer stays at the bottom | No frame exists; the user chose these.                                                                                                                                                                                                                         |
| (Nothing about the avatar celebration)                                                                                                                         | The avatar celebration in the assistant's chat waits only while a dialog is open (`dialog?.open`), not while a closed confirm stays in the store (`dialog !== null`)                                                | Found in slice 02's smoke test, already on `main`: a closed confirm is never cleared from the store, so after the onboarding reset's confirm the celebration did not play until a reload. The user chose to fold the one-line fix in on 2026-12-07.            |
| (Nothing about the Get started checklist)                                                                                                                      | The DAM Connection the platform makes with the assistant no longer counts as the person's "Create a connection" task                                                                                                | Found in slice 04's smoke test, on `main` since the assistant was made with that Connection: a new account's oldest unseen unlock was that task, so the assistant's chat never played the avatar celebration. The user chose to fold the fix in on 2026-12-07. |
| "The assistant points there when a user asks about data"                                                                                                       | An assistant made before this change has the old rules in its own `~/AGENTS.md` and follows the new rule only when it reads the `dam` skill's guide                                                                 | Found in slice 04's smoke test: an older assistant answered from the platform docs, while a new account's assistant pointed to the Terms of Use. The `dam` skill is how an older assistant gets a rule change; making it reliable is out of scope.             |
| (Plan: the welcome section in `assistant.md`)                                                                                                                  | The welcome is described in `getting-started.md`, with short edits and a link in `assistant.md`                                                                                                                     | `assistant.md` was at the style guide's 1500-word limit, and the welcome is what a new person meets.                                                                                                                                                           |
| (Frame sizes)                                                                                                                                                  | `Modal`, `Button` and theme tokens win over the frame's 16 px corners, its shadow and its 38 px button                                                                                                              | The user's rule: reuse the shared primitive, and treat a pixel or two of difference as a design inaccuracy.                                                                                                                                                    |

## Conventions & glossary

- **Welcome**: the modal this feature adds.
  In code, name it `AssistantWelcome` and keep it in `packages/ui/src/modules/assistants/`.
- **First landing** (the code says "first open" and "landing"): the one-time move from Home to the assistant's chat per page load.
- **Shared CurveBender**: the deployment's CurveBender Connection, which exists only when the chart sets `apiServer.curveBenderDeployment` ([`connection-presets.md`](../../architecture/connection-presets.md#deployment-preset-curvebender)).
  In the UI, `sharedCurveBender()` in `packages/ui/src/modules/sessions/lib/curve-bender.ts` finds it.
- **Seen**: the person closed or finished the welcome; `welcomed_at` is set.
- **Branding**: never write "DAM" or "Dammy" in code.
  The product name is `getBrand().name` and the assistant's name is `getBrand().assistantName` (`packages/ui/src/brand.ts`).
  "CurveBender" and "IBM-hosted" may stay literal, because step 2 shows only where the shared CurveBender exists, as the existing CurveBender card does.
- **Vocabulary**: "AI teammate" is the design's marketing phrase, as on the login page; it is not a retired word in [`docs/ubiquitous-language.md`](../../ubiquitous-language.md), so the table needs no change.
- **Skills to apply**: `/typescript-engineering` for server-side TS (slice 01, and the rules constant in slice 04); `/react-ui-engineering` for `packages/ui` (slices 02 and 03).
- **Figma**: before writing UI, pull the frames above with the remote Figma MCP (`mcp__plugin_figma_figma__*`: `create_session`, then `get_design_context` and `get_screenshot`) and keep them in context while the component is written.
  Query single frames; the whole section's metadata is too large.
  Never measure sizes from a screenshot.
- **Apostrophes**: the copy uses the typographic apostrophe (’), as the frames do: "can’t", "Let’s".
- **Comments**: follow [`docs/guidelines/comment-guidelines.md`](../../guidelines/comment-guidelines.md) and run `mise run check:comment-types`.
- **Docs**: follow [`docs/guidelines/documentation-guidelines.md`](../../guidelines/documentation-guidelines.md); one sentence per line; `mise run fix:markdown`.
- **Tests**: no new tests.
  Update the existing tests and helpers that the change breaks.

## Whole-feature smoke test

On the local cluster ([`cluster-ops`](../../../.agents/skills/cluster-ops/SKILL.md)), with the shared CurveBender key set, and the app at `http://localhost:4444`:

1. Sign in as `dev`.
   Open Settings › Internal features and press "Reset onboarding progress".
   The app goes Home and lands in the assistant's chat.
2. The welcome opens over an empty chat: no greeting, no celebration, no provider prompt.
   Step 1 matches frame `6477:2262`, with the install's product name in place of "DAM".
3. Press Next.
   Step 2 matches frame `6477:2372`.
   "Settings" opens Settings › Providers in a new tab; the welcome stays at step 2.
   The help row opens CurveBender's model usage guidance in a new tab.
4. Click outside the panel: nothing happens.
   Press Back, then Next twice.
   Step 3 matches frame `6477:2458`, with the assistant's name.
5. Press "Let’s go!".
   The welcome closes.
   The greeting and its ideas appear, then the avatar celebration.
   No CurveBender card stands above the composer.
6. Reload at the root URL.
   The welcome does not open.
   `dev` owns other Agents, so the app stays on Home; an account whose only Agent is the assistant lands in its chat again while it is unused, still with no welcome.
7. Reset again, and close the welcome with Esc at step 1.
   Reload: no welcome.
8. Switch to the dark theme and reset again: the panel is dark, the illustration band stays light, and the text reads well.
9. In the browser pane at 375 × 812 (`resize_window` preset `mobile`), reset again: the panel fits the width with 16 px gutters, the band scales, the text scrolls, and the footer stays visible.
10. Ask the assistant "Can I upload my customers' contact list?".
    It points to Settings › About › Terms of Use and states no rule of its own.
11. Check the two-step variant in one of two ways:
    - On an install without the shared CurveBender key, reset: the welcome has two steps, "1 of 2" and "2 of 2".
      The assistant holds no provider there, so the "Connect an LLM provider" prompt opens, and only after the welcome closes.
    - On the `dev` install, fake it in the page: take the QueryClient from React (walk a rendered node's `__reactFiber$…` up until `memoizedProps.client.getQueryCache` exists), remove the shared CurveBender Connection from the assistant's connections queries with `setQueryData`, and re-apply it from a `getQueryCache().subscribe` listener, because a refetch undoes it.
      Then reset.
      The welcome has two steps; no provider prompt opens, because the assistant still holds its own provider.

## Delivery

Each sub-issue is one atomic commit.
The whole feature lands as a single PR for https://github.com/dam-agents/dam/issues/6839.

After slice 03's smoke test, offer the user the issue comment below, with a screenshot of step 5 (the welcome just closed, the CurveBender card above the composer) on a fresh account.
The `dev` account shows the card's "offer" wording ("You can now use CurveBender…"), not a new person's "setup" wording, so the screenshot needs a fresh account.
Post it only with the user's OK.

> **The CurveBender card stays after the welcome**
>
> Welcome step 2 says that CurveBender is free.
> When the person closes the welcome, the assistant's new chat shows the existing CurveBender card above the composer: "You're set up with CurveBender, IBM-hosted open-source models.
> Start chatting, or switch providers anytime."
> So a new person reads the same message twice, a few seconds apart.
> The design shows no card after the welcome, in "Welcome · 4" or any later frame.
>
> This issue keeps the card unchanged, because:
>
> - it is the only place in the first session with the legal line "These models are currently only approved for restricted use cases";
> - it helps people who close the welcome early;
> - it has the "Use a different provider" action.
>
> If design wants to remove the repetition, please say so here.
>
> *\[screenshot: welcome closed, card above the composer\]*
