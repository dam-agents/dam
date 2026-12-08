# 03 — The Browser Card in the chat

**Part of:** The agent's browser reads as a viewer — see [README](./README.md)

## Context

An agent shows a page by writing a `platform://browser?url=…&at=…` link, which the chat draws today as an inline `Open <address>` chip that reads like a button.
The Figma (`Card designs` and the `Browser` frames) replaces it with a **Browser Card**: the address as its title, "Browser" in gray under it, gray on hover with a ⋮, a dark border while it is what the panel shows, and a muted unavailable form (README, decisions 5, 6, 8, 9).
The link format and the agent-browser skill's way of writing it do not change.

## Implementation plan

Apply `/react-ui-engineering`.

1. **The card.** Replace `packages/ui/src/modules/browser/components/browser-link-chip.tsx` with `browser-card.tsx` (`BrowserCard({ link })`), and render it from the `a` renderer in `packages/ui/src/components/markdown.tsx` in the chip's place.
   The link sits inside a paragraph, so the card's markup must stay valid there:
   - The container is a `span` with block layout (`not-prose flex w-full …`), never a `div`.
   - The card's main area is one `button` holding the title and the subtitle.
   - The ⋮ is a sibling `RowActionsMenu`, not nested in that button.
   - Match the Figma's measures: full width of the message column, rounded border, 2 lines, title medium weight, subtitle small and muted.
2. **Default.** The title is `browserLinkLabel(url)` (host and path, as today), the subtitle "Browser".
   Clicking the main area does what the chip did: `useOpenBrowser()(agentId, url)`.
   Keep `useAutoOpenBrowser(link)` exactly as it is.
3. **Hover.** The card turns gray (`bg-muted`) and shows the ⋮ (`RowActionsMenu`, label "Browser actions"); the ⋮ also shows on `focus-within`, so a keyboard reaches it.
   Its items: **Restart browser** and **Clear browser data** (danger), the latter behind today's confirmation.
   - Extract the two calls and the confirmation copy from `packages/ui/src/modules/sandboxes/components/sandbox-browser-section.tsx` into `packages/ui/src/modules/browser/hooks/use-browser-actions.ts`.
   - Make the settings section use the extracted hook too, so the copy lives once.
4. **Selected.** Add `browserActiveUrl: string | null` to the browser slice (`packages/ui/src/modules/browser/store.ts`).
   - `DockedBrowserPanel` writes `stream.page.url` to it while mounted and clears it on unmount.
   - A card whose `link.url` equals it, for the chat's agent, while the dock is that agent's browser, gets the dark border (`border-foreground`).
   - Compare URLs through `new URL(…).href` on both sides.
   - Decision 6 caps this at a few lines: if it needs more than the store field, the effect and the comparison, leave it out and say so in the commit body.
5. **Unavailable.** Extend `useBrowserAvailable` (`packages/ui/src/modules/browser/hooks/use-auto-open-browser.ts`) to say why the browser cannot open: offered, not offered (`requireConnectionAddress` off), or the agent disabled (`agent.disabled`).
   An unavailable card is not clickable, shows no ⋮, and draws the Figma's muted form: title "Browser" in muted text, subtitle the reason:
   - not offered: "The browser isn't offered on this agent."
   - disabled: "The agent is disabled."
6. **Words elsewhere.**
   - `docs/architecture/browser-panel.md` → **The Agent opens a page**: the chat renders the link as a Browser Card.
     Bump `Last verified:`.
   - The agent-browser skill (`packages/agents/base/rootfs/app/working-dir/.agents/skills/agent-browser/SKILL.md`): "renders it as a button" becomes "as a card".
   - Add **Browser Card** to `docs/ubiquitous-language.md`, after **Browser Panel**: "The card in a chat for a page the agent opened in its browser, titled with the page's address; it opens the Browser Panel on that page."
7. Update unit tests whose expectations change (search `packages/ui/src/__tests__/unit` for `Open ` labels and `browser-link`).

## Acceptance criteria

- [ ] A `platform://browser` link in a reply renders as a full-width card: address title, "Browser" under it; no `Open …` text anywhere.
- [ ] Clicking it opens the panel on its address; a fresh link still opens the panel once by itself.
- [ ] Hover (and keyboard focus) shows the gray state and a ⋮ with Restart browser and Clear browser data; Clear asks first.
- [ ] While the panel shows the card's address, the card has the dark border; navigating the panel elsewhere removes it (or the commit says why it was left out).
- [ ] On an agent that does not offer the browser, or a disabled one, the card is muted with the matching reason and does nothing on click.
- [ ] The rendered HTML has no `div` or `button` nested where a paragraph or button forbids it (no React hydration or DOM nesting warnings in the console).
- [ ] `mise run check` and `mise run test` pass.

## Smoke test

- `mise run check` and `mise run test`.
- With the UI from the branch (Vite dev server against the cluster is enough): in a chat, ask the agent to start a server and show it; check the card's look against the Figma's `Card designs` frame, hover it, use ⋮ → Restart browser, click the card, watch the border; then open a chat of an agent created with `requireConnectionAddress: false` holding such a link and read the unavailable card.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
