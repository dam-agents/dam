# Sealed artifact pages

> Working plan — temporary, committed on the feature branch.
> Deleted once the feature ships.

**Issue:** https://github.com/dam-agents/dam/issues/7592

## Goal

An artifact page is cut off from the app, but not from the internet.
Its code can contact any server from the browser of whoever opens it, and no network rule or approval sees that.
A **sealed page** loads nothing from outside the platform and three allowed library hosts, and cannot send itself to another address.
What an artifact shows or reads then stays in the page.

This plan covers the first rollout step only: an internal feature that an owner turns on for their own artifacts.
The experimental step and the removal of the flag are later changes, after the trial.

## Approach

The decisions are in the grilling log on the issue: https://github.com/dam-agents/dam/issues/7592#issuecomment-7732899885.
Read it before the first sub-issue.
The parts every sub-issue assumes:

- **Every artifact kind is sealed**: HTML, React, Markdown, code and images, interactive or not.
- **The owner's flag decides.**
  The internal feature `sealed-artifacts` is read from the artifact's owner, never from the viewer, because a viewer of a share link may have no account.
  With the flag off, nothing changes.
- **Old and new artifacts.**
  The rule is applied when a page is shown, so it holds for every version.
- **The rule is a Content Security Policy, and it must come from outside the page.**
  A browser test in Chrome 156 showed that a policy inside the page blocks its requests but does not stop the page from sending itself to another address.
  A policy on the surrounding frame stops both, also a form submit.
  Firefox and Safari are not checked yet.
- **Two surfaces, one policy.**
  All text kinds render through `renderTextKindInner` in `packages/api-server/src/modules/artifact-library/viewer/renderer.ts`.
  On a share link the content host sends the policy as a response header, and the share page limits where its frame may go.
  In the app the artifact is a `srcdoc` frame with no response of its own, so it is nested in a small platform frame, the **shell**, that carries the policy.
  A nested `srcdoc` frame inherits the policy of its parent before its first byte is read.
- **Allowed hosts**: `cdnjs.cloudflare.com`, `esm.sh` and `cdn.tailwindcss.com`, for scripts, styles and fonts only.
  These are the hosts the platform's own viewers load from today.
- **Images go into the page** as `data:` addresses, or come from page data as `blob:` addresses.
  Outside images and outside frames are blocked.
- **No server-side detection.**
  The platform does not read pages or store what was blocked.
  The browser's block reports reach the app only to show a notice, and page code can fake or hide them, so they never decide anything.
- **Migration is the agent's work.**
  The owner asks the agent in a chat, and the agent's guidance says how.
  There is no button and no bulk action.

Architecture pages this touches: [artifact-library](../../architecture/artifact-library.md), [interactive-pages](../../architecture/interactive-pages.md), [features](../../architecture/features.md) and [security-and-credentials](../../architecture/security-and-credentials.md).

## Sub-issues

| #   | Title                   | Scope                                                                                   | Depends on |
| --- | ----------------------- | --------------------------------------------------------------------------------------- | ---------- |
| 01  | The switch and the rule | The internal feature, the policy as one domain function, the check of `esm.sh`          | —          |
| 02  | Sealed on a share link  | The content host sends the policy; the share page limits its frame                      | 01         |
| 03  | Sealed in the app       | The preview is nested in a shell frame that carries the policy and relays the bridge    | 01, 02     |
| 04  | The blocked notice      | A page reports blocks; the owner and the viewer each see one line                       | 02, 03     |
| 05  | Agent guidance          | Skill, `dam artifact` help text and the publish warning say the rule and how to migrate | 01         |
| 06  | Docs                    | Architecture pages, glossary, features list, QA profile                                 | 01–05      |

```mermaid
graph LR
  01 --> 02 --> 03 --> 04 --> 06
  01 --> 05 --> 06
```

## Conventions & glossary

- **Sealed page**: an artifact shown under the policy.
  **Shell**: the platform frame around a sealed page in the app.
  **Blocked notice**: the one line the app or the share page shows when the browser blocked something.
- Apply `/typescript-engineering` for server-side TypeScript and `/react-ui-engineering` for `packages/ui`.
- Build, check and test only through `mise run`; never call `pnpm`, `helm` or `kubectl` directly.
- Before any code comment, follow `docs/guidelines/comment-guidelines.md`, and run `mise run check:comment-types` after changing code.
- Never hardcode the brand; user-visible text goes through `getBrand()`.
- In Markdown, each sentence of prose is on its own line; `mise run fix:markdown` applies it.
- **Spec.**
  The Rules and Examples go in a new capability file, `packages/e2e/acceptance/features/artifacts/sealed-pages.feature`, written per `docs/guidelines/acceptance-criteria.md`.
  Each sub-issue adds its own Rule and Examples in the same commit, so the branch stays green.
  A Rule that no step of the suite can drive yet, such as one that opens a share link signed in, is written and tagged as its sibling Rules in `sharing.feature` are.
  This is the one place the plan asks for new tests: decision 12 of the grilling log moves the proof that the exits are closed into automated tests.
- **Web UI proof.**
  The pull request carries screenshots of the blocked notice in the running app.

## Whole-feature smoke test

On the local cluster (`cluster-ops` skill), signed in as a user with an agent:

1. Publish an HTML artifact that loads an outside image, runs `fetch` to an outside address, embeds an outside frame, and has one control that sets `location` to an outside address and one that submits a form to it.
2. With the feature off, open the artifact in the app: the image shows and every request leaves, as today.
3. Turn on **Sealed artifacts** in Settings, on the Internal features tab.
4. Open the artifact again: the image and the frame are empty, the browser's network panel shows no request to the outside address, and both controls leave the page where it is.
   The blocked notice shows above the page.
5. Make the artifact public and open its share link in a private window: the same holds, and the share page shows its own notice.
6. Open a React artifact, a Markdown artifact with a code block, and an interactive page that reads page data and calls its agent: each renders and works, with no blocked notice.
7. Ask the agent in a chat to fix the first artifact, then open the new version: the notice is gone.

## Delivery

Each sub-issue is one atomic commit.
The whole feature lands as a single PR for https://github.com/dam-agents/dam/issues/7592.
