# 06 — Docs

**Depends on:** 04-blocked-notice, 05-agent-guidance
**Part of:** Sealed artifact pages — see [README](./README.md)

## Context

The architecture pages are the source of truth for what a subsystem guarantees, and this feature adds a rule that must keep holding.
This slice writes it down once the behaviour is in the branch, and adds the term to the glossary.

## Implementation plan

Follow `docs/guidelines/documentation-guidelines.md`.
Never link or name an ADR.

1. **`docs/ubiquitous-language.md`.**
   Add **Sealed Page** to the Artifact Library context: an Artifact shown under a policy that lets it load only from the platform and the allowed library hosts and stops it from leaving, decided by its owner's `sealed-artifacts` feature.
   Say what it is not: it does not stop a link that a person clicks.
2. **`docs/architecture/artifact-library.md`.**
   Add a section "Sealed pages" under "The share host — trust boundary": what is blocked, the allowed hosts, that the owner's feature decides, that the policy comes from the content host's response on a share link and from the shell in the app, and why it cannot live in the page.
   Add the guarantee: a sealed page reaches no server but the platform and the allowed library hosts.
   Add a "Known limits" list: links that open in a new tab, anything the allowed hosts can be made to do, and the browsers not yet checked.
3. **`docs/architecture/interactive-pages.md`.**
   One paragraph: a sealed interactive page gets its data only through page data and its agent's server, and the publish warning for outside scripts.
4. **`docs/architecture/features.md`.**
   Add sealed artifacts to the list of internal features, with a link to the new section.
   Note that this flag is read from an artifact's owner when the artifact is shown.
5. **`docs/architecture/security-and-credentials.md`.**
   In "Trust boundaries", one sentence: an artifact runs in the viewer's browser, outside the egress gate, and a sealed page is what holds it.
6. **Profiles.**
   Add the blocked notice and the feature switch to `.quality-inspector/qi-profile-dam/SKILL.md`, so a tester knows the line and when it shows.
   `.design-desk/dam/` changes only if a screen moved, which this feature does not do.
7. Set each touched page's `Last verified` date, and run `mise run fix:markdown`.

## Acceptance criteria

- [ ] The glossary defines Sealed Page, and the pages use that term.
- [ ] `artifact-library.md` states the guarantee and the known limits.
- [ ] `features.md` lists the feature.
- [ ] No page links or names an ADR, and no page states something the code does not do.
- [ ] `mise run //docs:check` passes.

## Smoke test

Run `mise run fix:markdown` and `mise run //docs:check`.
Run the `/doc-drift` skill on the branch and resolve what it reports for the architecture pages.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
