# 04 — The blocked notice

**Depends on:** 03-sealed-in-the-app
**Part of:** Sealed artifact pages — see [README](./README.md)

## Context

A sealed page with an outside image shows a gap and says nothing.
This slice turns the gap into a task for the agent: the page reports that the browser blocked something, and the app shows one line outside the page.
The owner's line says to ask the agent.
A viewer of a share link gets a shorter line with no instruction.
There is no button and no stored record, and page code can fake or hide a report, so a report never decides anything but the notice.

## Implementation plan

Apply `/typescript-engineering` for the server side and `/react-ui-engineering` for `packages/ui`.

1. **The message.**
   Add `ARTIFACT_BLOCKED_TYPE = "artifact.blocked"` and its schema beside the other bridge message types in `packages/api-server-api/src/modules/artifact-library/page-data.ts`.
   The message carries nothing the app shows: no address and no count that page code could shape.
2. **The reporter.**
   Add a small platform script, next to `ARTIFACT_SIZE_REPORTER` in `packages/api-server/src/modules/artifact-library/viewer/print-size.ts` or in a file of its own beside it.
   It listens for the browser's `securitypolicyviolation` event and posts the message to `window.parent`, at most once per page load.
   A block of a request fires in the artifact's document, and a block of leaving fires in the document around it.
   So the script goes in two places when the page is sealed: the prelude of every text kind in `renderer.ts`, and the shell.
   On a share link, the share page (`renderWrapper`) listens for the event in its own document too.
3. **The owner's notice.**
   Add a hook `useArtifactBlocked(frame)` under `packages/ui/src/modules/artifacts/hooks/`, written like `use-artifact-storage.ts`: it accepts the message only from the frame's own window.
   `ArtifactPanel` in `packages/ui/src/modules/artifacts/components/artifact-panel.tsx` shows one line above the frame while the hook reports a block for the version on screen.
   Text for an artifact with a publishing agent: "Some content was blocked because it loads from another site.
   Ask the agent to fix it."
   Text for one without, such as an upload: "Some content was blocked because it loads from another site.
   Edit the source or upload a fixed file."
   Use the existing notice or banner component of the design system; add no new pattern.
4. **The viewer's notice.**
   In `renderWrapper`, add a line in the share page's banner, hidden until the page reports a block: "Some content on this page was blocked because it loads from another site."
   It sits outside the frame, where the snapshot stamp sits, so the artifact cannot cover it.
5. **The spec.**
   In `sealed-pages.feature`, add the Rule "The owner of a sealed artifact is told when content was blocked", with one `@ui` Example where Ada opens an artifact that shows an image from another site, and one where she opens an artifact that needs nothing from outside and is told nothing.
   Add the viewer's line to the Rule for share links from slice 02, under the same tags.

## Acceptance criteria

- [ ] An artifact that needs nothing from outside shows no notice.
- [ ] A sealed artifact with an outside image shows the owner's line above the page, in the chat's side panel, in the Artifacts library and on its own page.
- [ ] A page that tries to leave shows the same line.
- [ ] The line for an artifact with no publishing agent does not mention the agent.
- [ ] A share link of a sealed artifact with an outside image shows the viewer's line in the banner.
- [ ] Switching to a version that loads nothing from outside removes the line.
- [ ] With the feature off, no reporter script is in the page and no line shows.
- [ ] No brand name is hardcoded in the new text.

## Smoke test

Run `mise run //packages/api-server-api:check`, `mise run //packages/api-server:check`, `mise run //packages/ui:check`, `mise run //packages/api-server:test`, `mise run //packages/ui:test` and `mise run check:comment-types`.
On the local cluster, with the feature on, open the test artifact from the README's smoke test: the owner's line shows.
Open its share link in a private window: the viewer's line shows.
Open a Markdown artifact with no outside content: no line.
Capture screenshots of both notices for the pull request.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
