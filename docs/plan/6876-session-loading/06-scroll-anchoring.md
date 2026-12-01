# 06 — Scroll anchoring

**Depends on:** 05-client-session-cache
**Part of:** Session loading — see [README](./README.md)

## Context

While a person scrolls through a session, the view sometimes jumps about half a page by itself.
`use-chat-scroll.ts` corrects only one case: before an older page is prepended it turns `overflow-anchor` off and afterwards shifts `scrollTop` by the change in `scrollHeight`, once.
Candidate causes: content above the viewport growing after that correction (images, highlighted code, thinking or tool output expanding), a history refresh remounting messages (fixed at its root by slice 05's stable ids), and the `ResizeObserver` stick-to-bottom rule firing within 60 px of the bottom.
This slice first reproduces the jump and names its cause, then keeps the reading position on the same message in every case.

## Implementation plan

Apply `/react-ui-engineering`.

1. **Reproduce** on a local cluster in Chromium (agent-browser) and, if available, Safari/WebKit (Playwright's WebKit): a session of 500+ messages with images and long tool outputs; scroll up slowly through several older pages, and also while a reply streams.
   Log, from a temporary `scroll` listener, every `scrollTop` change not caused by input.
   Name the cause(s) in the commit message.
2. **Message anchor** in `packages/ui/src/modules/sessions/hooks/use-chat-scroll.ts`, replacing the height-delta correction: while the person is not stuck to the bottom, keep `{ messageId, offset }` of the first message whose box intersects the viewport's top (from the scroll handler; messages carry `data-message-id` from slice 05's ids, added in `chat-message.tsx`).
   On every layout change that can move content above it (the `messages` layout effect, and the existing `ResizeObserver` on the inner element), find that element and set `scrollTop` so its top is at `offset` again.
   Keep `overflow-anchor: none` on the container so the browser's anchoring does not fight it.
3. **Stick-to-bottom** only while the person has not scrolled up since the last time they were at the bottom (a flag set by user input, wheel / touch / key, not by the 60 px distance alone), so a resize near the end does not pull a reader down.
4. Keep the existing behaviour: open pinned to the bottom, the jump button past 200 px, following a streaming reply at the bottom.

## Acceptance criteria

- [ ] The commit message names the cause(s) of the jump found in step 1.
- [ ] Scrolling up through older pages of a long session, the message at the top of the view stays there while each page loads, also when its images load afterwards.
- [ ] Expanding a tool output or thinking block above the view does not move what is being read.
- [ ] A history refresh (slice 05's swap) while scrolled up does not move the view.
- [ ] At the bottom, a streaming reply is still followed; scrolled up a little, it is not.
- [ ] `mise run //packages/ui:test` and `mise run check` pass.

## Smoke test

`mise run //packages/ui:test`, `mise run check`.
In the UI on a local cluster, in the long session from step 1: scroll up through three older pages reading one message each time; it never leaves its place.
Switch to another session and back while scrolled up: the view comes back without jumping.
