# 05 — Agent guidance

**Depends on:** 01-switch-and-rule
**Part of:** Sealed artifact pages — see [README](./README.md)

## Context

Agents write the pages, so they must write them for a sealed page from the first day, for every owner and not only for owners in the trial.
Artifacts written during the trial are then already right, and the later rollout breaks only old pages.
The same guidance tells an agent how to migrate an artifact when its owner asks.
The guidance ships in the agent image, so an agent on its own image, or with a skill its user edited, does not get it: that is an accepted limit.

## Implementation plan

1. **The skill.**
   Edit `packages/agents/base/rootfs/app/working-dir/.agents/skills/platform-artifacts/SKILL.md`.
   Widen its description so it also triggers when the owner asks to fix an artifact whose content was blocked, for any kind of artifact.
   Add a section "Pages load nothing from outside":
   - A page carries everything it shows.
     An image goes into the page as a `data:` address, or into page data on an interactive page.
   - Scripts, styles and fonts may come only from the allowed hosts; name the three from `SEALED_LIBRARY_HOSTS`.
   - No outside frames: write a link where a video or a map was.
     A link opens in a new tab when a person clicks it.
   - No request to another site from the page: get data through page data or `platform.request`.
   - A text artifact is shown only up to 10 MB, so a page with many images is an interactive page that keeps them in page data.
2. **How to migrate.**
   Add a section "Fixing an artifact whose content was blocked":
   list your artifacts and download the source with `dam artifact`, find every address outside the allowed hosts, replace each as the rules above say, and publish a new version, which keeps the share link.
   For "all my artifacts", go through each and skip the ones that need nothing.
   When a network rule stops the download of an image, the owner decides the request; if they refuse, leave a plain link to the image.
3. **The command's help text.**
   In `packages/cli/src/modules/artifact/commands/create.ts` and `update.ts`, add one sentence to the description: a page loads nothing from other sites except scripts, styles and fonts from the three allowed hosts.
   A plain artifact gets its guidance here, because the skill is read only for interactive pages and fixes.
4. **The publish warning.**
   `checkInteractivePage` in `packages/api-server/src/modules/artifact-library/domain/page-check.ts` warns about every outside script.
   Split the warning by `SEALED_LIBRARY_HOSTS`: a script from an allowed host keeps today's words, and one from any other host says that a sealed page blocks it and names the allowed hosts.
   Update the expectation in the existing `artifact-page-check.test.ts` to the new words.
5. **The shipped-skill manifest.**
   Run `mise run fix:skill-manifest`, so the new version of the skill has its hash in `packages/agents/base/rootfs/usr/local/share/dam-skill-manifest.json`.
6. **Shipped pages.**
   Check that no HTML or React file that a shipped skill or starter template publishes loads from a host outside the allowed three, and fix any that does.

## Acceptance criteria

- [ ] The skill names the three allowed hosts and matches `SEALED_LIBRARY_HOSTS`.
- [ ] The skill says how to migrate one artifact and all artifacts of the agent.
- [ ] `dam artifact create --help` and `dam artifact update --help` state the rule in one sentence.
- [ ] Publishing an interactive page with a script from a host outside the allowed three returns the new warning; one from an allowed host returns the old one.
- [ ] `mise run check:skill-manifest` passes.
- [ ] No shipped template loads from a host outside the allowed three.

## Smoke test

Run `mise run check:skill-manifest`, `mise run //packages/cli:check`, `mise run //packages/api-server:check`, `mise run //packages/api-server:test` and `mise run fix:markdown`.
On the local cluster, after `mise run cluster:build agents` and a restart of the agent, ask the agent for an HTML page with a chart and a photo: the published source loads its chart library from an allowed host and holds the photo inside itself.
Then give it an old artifact with an outside image and ask it to fix it: the new version shows the image with the feature on.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
