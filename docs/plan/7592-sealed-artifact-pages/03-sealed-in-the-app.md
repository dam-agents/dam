# 03 — Sealed in the app

**Depends on:** 02-sealed-on-a-share-link
**Part of:** Sealed artifact pages — see [README](./README.md)

## Context

In the app an artifact is a `srcdoc` frame, so there is no response to put a policy header on.
A policy written into the page itself does not stop the page from leaving, and page content could come before it.
This slice nests the artifact in a **shell**: a small platform document that carries the policy and holds the artifact in an inner `srcdoc` frame.
The inner frame inherits the policy, and the shell's `frame-src` stops it from going anywhere.
The app's hooks keep talking to one frame, because the shell passes every bridge message through.

## Implementation plan

Apply the `/typescript-engineering` skill; the UI should need no change, and if it does, apply `/react-ui-engineering`.

1. **The shell.**
   In `packages/api-server/src/modules/artifact-library/viewer/renderer.ts`, add `renderSealedShell(inner: string): string`.
   The document is, in this order: the doctype, a `<meta http-equiv="Content-Security-Policy">` with `sealPolicy({ self: false })`, a style that makes the inner frame fill the shell with no border, the inner `<iframe sandbox="…" srcdoc="…">`, and the relay script.
   The policy tag is the first thing after the doctype.
   The inner frame's `sandbox` value is the one `DeferredFrame` uses in `packages/ui/src/modules/artifacts/components/deferred-frame.tsx`, so the page can do inside the shell what it can do today.
   Escape the inner document for an attribute with the renderer's `escapeHtml`.
2. **The relay.**
   The shell's script forwards a `message` event from the inner frame's window to `window.parent`, and one from `window.parent` to the inner frame's window, and drops every other event.
   Every host hook under `packages/ui/src/modules/artifacts/hooks/` checks `event.source` against `frame.contentWindow` and answers with `postMessage` on it, so with the relay they work unchanged.
   Check each one: prompt, request, page data, storage, size and print, and the snapshot check.
3. **Wrap the preview.**
   Add `sealed: (ownerSub: string) => Promise<boolean>` to the dependencies of `createArtifactLibraryService`, wired through `composeArtifactLibraryForOwner` in `compose.ts` from `sealedArtifactsOnFor` in `bootstrap.ts`.
   In `artifact-library-service.ts`, `getPreviewHtml` (both the live and the snapshot branch) and `getSnapshotCheckHtml` return `renderSealedShell(html)` when the artifact's owner is sealed.
   Read the owner from the artifact row, not from the caller.
4. **Size.**
   The shell adds little to the document, but the preview has a size limit (`PREVIEW_MAX_BYTES`): make sure a page just under the limit still previews.
5. **The spec.**
   In `sealed-pages.feature`, add the Rule "A sealed artifact loads nothing from another site and cannot leave", with Examples that run on the web UI (`@ui`):
   one for an outside image, one for a request the page's script makes, one for a page that sends itself to another address.
   Each Then states that nothing reached the other site.
   Add the Rule "A sealed artifact still works with its agent", with one Example of an interactive page that reads page data and sends a prompt.
   Add a Given step for the feature, modelled on `"{word} has the restricted agents feature turned {word}"` in `packages/e2e/acceptance/src/steps/agents.steps.ts`.
   The UI Driver in `packages/e2e/acceptance/src/drivers/ui/artifacts.ts` watches the page's requests, frames included, to state that none went to the other site.

## Acceptance criteria

- [ ] With the owner's feature off, `getPreviewHtml` returns the same document as before.
- [ ] With it on, the preview is the shell, and the artifact renders inside it at full size.
- [ ] A sealed HTML artifact cannot load an outside image, script, style, font or frame, cannot reach an outside address with `fetch`, and cannot leave by setting `location` or by a form.
- [ ] A script placed before `<head>` in the artifact's source is under the policy too.
- [ ] An interactive page inside the shell still reads page data, sends a prompt, calls its agent's server, keeps its browser storage and prints at full height.
- [ ] React, Markdown and code artifacts render inside the shell.
- [ ] The Share dialog's snapshot check still runs on a sealed page.
- [ ] The new Examples pass on the web UI, and the same Examples fail when the shell is removed.

## Smoke test

Run `mise run //packages/api-server:check`, `mise run //packages/api-server:test`, `mise run //packages/ui:test` and `mise run check:comment-types`.
Run the acceptance Examples of `sealed-pages.feature` on the test cluster with `mise run e2e:loop`, per the `cluster-ops` skill.
On the local cluster, with the feature on, open the test artifact from the README's smoke test in the chat's side panel, in the Artifacts library and on its own page: in all three the image is empty, the network panel shows no outside request, and the two controls leave the page where it is.
Open an interactive page and press a button that sends a prompt: the prompt arrives.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
