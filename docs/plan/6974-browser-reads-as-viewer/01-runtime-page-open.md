# 01 — The runtime says whether a page is open

**Part of:** The agent's browser reads as a viewer — see [README](./README.md)

## Context

The agent menu may list Browser only while the agent's browser has a page open (README, decisions 2–3).
Only the runtime can tell, and its one read today, `browser.watch`, launches Chromium and holds it as a viewer.
This slice adds `browser.inUse`, the read that answers without launching or holding anything, exactly as the README's **Contract** pins it.
Backend only.

## Implementation plan

Apply `/typescript-engineering`.

1. **Shared blank list.** Move `BLANK_URLS` out of `packages/ui/src/modules/browser/lib/tabs.ts` into a new `packages/agent-runtime-api/src/modules/browser/blank.ts` as `isBlankAddress(url: string): boolean` (`""`, `about:blank`, `chrome://newtab/`, `chrome://new-tab-page/`, `chrome://new-tab-page-third-party/`), and export it from `packages/agent-runtime-api/src/index.ts`.
   Make `tabLabel` in `tabs.ts` use it.
   Leave `NEW_TAB_URL` in `browser-cdp.ts` alone.
2. **Contract.** In `packages/agent-runtime-api/src/modules/browser/`: add `browserInUseSchema` to `schemas.ts` (export it from the index beside `browserSnapshotSchema`), `BrowserInUse` and `inUse(signal?)` on `BrowserService` in `types.ts` (extend its `UNIT_BOUNDARY_DESCRIPTION`), and `inUse` to `browserRouter` in `router.ts` as a subscription shaped like `watch`: refuse through `toTrpcError`, then `yield` each value.
3. **Reading the tabs without launching.** In `packages/agent-runtime/src/modules/browser-preview.ts` (or a small `browser-in-use.ts` beside it, composed in `composeBrowser`), with the preview's `profileDir`:
   - Chromium runs when the pid in `<profileDir>/.platform-browser.pid` is alive and its `/proc/<pid>/cmdline` carries `--user-data-dir=<profileDir>` — the check `platform-browser` itself makes (`packages/agents/base/rootfs/usr/local/bin/platform-browser`, `runs()`).
   - Its DevTools port is the first line of `<profileDir>/.platform-browser.port`, else of `<profileDir>/DevToolsActivePort` (agent-browser deletes the latter before each launch; the launcher keeps the copy).
   - `GET http://127.0.0.1:<port>/json/list` with a short timeout; `pageOpen` is whether any entry has `type === "page"` and a URL that `isBlankAddress` rejects.
   - Anything missing, dead or unanswered is `false`, never an error.
     Never call `agent-browser` here: every one of its commands can launch Chromium.
4. **The subscription.** One poller per runtime, every 3 s, running only while at least one `inUse` subscriber exists; each subscriber gets the current value at once and then only changes.
   Reuse the async-generator shape of `watchBrowser` (abort signal, wake on change).
   It is not a viewer: it does not touch `viewers`, start the display, or report the agent busy.
   Refuse with `refusal()` as `watch` does.
5. **Restart check (from the plan's open questions).** By hand on a running agent: open a page with `agent-browser open`, then `browser.restart`; note in the commit body whether the page comes back after the relaunch.
   Either answer is correct for `inUse`, since it reads what is really open; the note feeds the architecture page in slice 02.
6. Update the test files whose imports move (`packages/ui/src/__tests__/unit/browser-tabs.test.ts` if it reads `BLANK_URLS`).

## Acceptance criteria

- [ ] `browser.inUse` exists in `agent-runtime-api` with exactly the README's contract, and `mise run check` passes.
- [ ] On an agent whose Chromium is not running, `inUse` answers `{ pageOpen: false }` and Chromium is still not running afterwards (`pgrep -f platform/browser` finds nothing).
- [ ] With only a blank tab open it answers `false`; after `agent-browser open http://localhost:<port>` it answers `true` within ~3 s; after that tab closes, `false` again.
- [ ] On an agent that does not require named connections it is refused with `FORBIDDEN`.
- [ ] `tabLabel` still names a blank tab "New tab" (existing `browser-tabs` tests pass).
- [ ] `mise run test` passes.

## Smoke test

- `mise run check` and `mise run test`.
- In a sandbox with the display stack (this one has it), with the runtime built from the branch: subscribe from the devtools console of the UI's Vite dev server: `const { agentTrpc } = await import('/src/modules/agents/agent-trpc.ts'); agentTrpc('<agentId>').browser.inUse.subscribe(undefined, { onData: console.log })`, then run `agent-browser close`, `agent-browser open about:blank`, `agent-browser open http://localhost:4444`, `agent-browser tab close` in turn and watch `false → false → true → false`.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
