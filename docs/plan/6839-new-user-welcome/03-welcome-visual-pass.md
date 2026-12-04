# 03 — The welcome looks like the design

**Depends on:** 02-welcome-behaviour
**Part of:** A welcome for new users — see [README](./README.md)

## Context

Slice 02 made the welcome work with plain visuals.
This slice makes it match the Figma frames: the illustration art, the icon chips, the text sizes, the link row and the step dots.
It also settles what no frame shows: the dark theme, phones, and desktop windows too short for the panel.
It changes how the welcome looks, not what it does.
Apply the `/react-ui-engineering` skill.

## Before you write UI

Pull these frames from Figma (`DAM-JAM`, key `93lUWAALRL6P1oqt79jciK`) with the remote Figma MCP (`create_session`, then `get_design_context` and `get_screenshot`), and keep them in context while you edit the component:

- step 1: modal `6477:2262`, band `6477:2263`;
- step 2: modal `6477:2372`, band `6477:2373`;
- step 3: modal `6477:2458`, band `6477:2459`.

Never measure a size from a screenshot.
Where a shared primitive exists (`Modal`, `Button`, theme tokens), it wins over the frame, even when the frame differs by a pixel or two.
The frame gives the values for the parts with no primitive: the illustration bands, the feature rows and their icon chips, the step dots, the link row, and the text sizes.

## Implementation plan

1. **Illustration art.**
   Export each band frame from Figma as one SVG file, without its Close layer (`6477:2302`, `6477:2384`, `6477:2495`), because the X is a real button.
   Ship the files the way the UI already ships SVG art (see `packages/ui/public/icons/`), keep each SVG's root width and height, and give each image an empty `alt`.
   Put them in the blocks slice 02 left: 166 px high on step 1, 316 px on the others, background `#fafaf9`.
2. **Text.**
   Sizes from the frames: counter 13 px medium, muted; title 26 px semibold; body 15 px, muted; feature title 15 px semibold; feature body 14 px, muted; line height 1.45.
   Colours stay theme tokens, never the frame's hex values.
   Content padding and gaps come from the frames (32 px sides, 24 px top and bottom, 14 px between blocks).
3. **Feature rows** (step 1).
   40 px icon chip with 10 px corners, 14 px gap to the text.
   Chip 1: card background with a border, `SlackColorIcon` (`packages/ui/src/components/brand-icons.tsx`) at 20 px.
   Chip 2: fill `#DE9950`, Carbon `Security` at 20 px, white.
   Chip 3: fill `#5B76D2`, Carbon `EventSchedule` at 20 px, white.
   The two fills are the avatar palette's orange and blue (`packages/api-server-api/src/modules/agents/avatar/svg.ts`).
4. **Step 2.**
   "Settings" uses the app's inline link style.
   The link row: a bordered row with 8 px corners, a 32 px chip with Carbon `Help` at 16 px, the label in 15 px semibold, and Carbon `Launch` at 16 px at the end.
5. **Step dots.**
   Active: a 22 × 8 px pill; inactive: 8 × 8 px; 6 px gap; 4 px corners; theme tokens, so both themes read.
6. **Dark theme.**
   The panel follows the theme, as every modal does.
   The band and its art stay light in both themes.
   The X sits on the light band, so give it a fixed dark ink there, not the theme's foreground.
   Check every text against its background in both themes.
7. **Height and scrolling, at every window size.**
   On desktop, every step has the frame's height (681 px) through the `Modal`'s `heightClass`, so the buttons stay in place as the person clicks through.
   The `Modal` caps the panel at 85% of the window height on desktop (`md:max-h-[85vh]` in `packages/ui/src/components/modal.tsx`) and at 95% on phones, so on a short window the panel is shorter than 681 px.
   Make the content between the band and the footer scroll, and keep the footer fixed at the bottom of the panel, on every window size.
8. **Phones.**
   Keep the `Modal` primitive's small-screen behaviour (full width minus 16 px gutters).
   The band keeps its aspect ratio as it scales with the width.

## Acceptance criteria

- [ ] Each step matches its Figma frame in layout, text sizes, art, icon chips, link row and step dots, with the primitive's values where the README's decisions say so.
- [ ] The buttons do not move between steps on a desktop window tall enough for the panel.
- [ ] On a 1280 × 720 window, the panel fits, the content scrolls, and the footer stays visible.
- [ ] In the dark theme the panel is dark, the band stays light, the X reads on the band, and all text has enough contrast.
- [ ] At 375 × 812 the panel fits with 16 px gutters, the band scales, the content scrolls, and the footer stays visible.
- [ ] No temporary Figma asset URL is left in the code.
- [ ] `mise run check`, `mise run test` and `mise run check:comment-types` pass.

## Smoke test

1. Run `mise run check` and `mise run test`.
2. Build and deploy the UI to the local cluster (`cluster-ops` skill), or run it against the cluster as the skill describes.
3. In the browser pane at `http://localhost:4444`, signed in as `dev`, reset the onboarding and walk the three steps against frames `6477:2262`, `6477:2372` and `6477:2458`.
   Check sizes with `getComputedStyle` and `getBoundingClientRect`, never from a screenshot.
4. Walk steps 8 and 9 of the README's whole-feature smoke test (dark theme, phone), and repeat step 3 at 1280 × 720 (`resize_window`).
5. Reset `resize_window` to the `desktop` preset when done.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
