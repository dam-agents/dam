# 10 — Docs and profiles

**Depends on:** 01 to 09
**Part of:** the left nav tree — see [README](./README.md)

## Context

The code of slices 01 to 09 changes rules that the architecture pages state, and adds a second left nav that the Design Desk and the Quality Inspector should know about.
This slice brings the pages and the profiles in line with the code.
It is the last slice so that it describes what was built, not what was planned.

## Implementation plan

Follow [`docs/guidelines/documentation-guidelines.md`](../../guidelines/documentation-guidelines.md).
Each sentence goes on its own line; `mise run fix:markdown` applies it.
Never link or name an ADR, and never name this plan: it is deleted before the feature merges.

### Architecture pages

1. [`docs/architecture/home-feed.md`](../../architecture/home-feed.md):
   - "The attention record": a row also says whether the Session failed and when its owner last wrote in it.
   - "The sidebar": add the tree as the second nav, behind its Internal Feature.
     State its rules: what a group shows, that recent rows follow the user's own last prompt, that an event never moves a row, what the counts count, and that pins keep the user's order inside each agent.
   - State what wakes an agent: nothing in the tree, except opening a "more" list and unfolding a Shared Agent.
   - "Guarantees": add the ones that now hold, and check each existing one still reads true with the tree on.
     "An Agent Editor gets no Home feed items or unread marks for a Shared Agent" stays true.
   - Update `Last verified`.
2. [`docs/architecture/sessions.md`](../../architecture/sessions.md): a Session reports that its last turn failed, and when each person last sent a prompt; say when failed is set and cleared, and that a cancelled turn is not failed.
   Say that the session list can be searched by name.
3. [`docs/architecture/agent-editors.md`](../../architecture/agent-editors.md): what an Agent Editor sees of a Shared Agent in the tree.
4. [`docs/architecture/persistence.md`](../../architecture/persistence.md): only if it lists what the pins or the record store; then add the pin's position and the two record fields.
5. [`docs/architecture/features.md`](../../architecture/features.md) got the feature's line in slice 05; check it still matches.

Run the `doc-drift` skill over the branch and settle what it finds.

### Glossary

6. [`docs/ubiquitous-language.md`](../../ubiquitous-language.md):
   - "Words users read": the row "Sessions (sidebar)" describes today's nav.
     Keep it, and add the tree's user-facing words beside it, marked as shown only with the Internal Feature on.
   - Add the terms the code now uses for the tree, each with a one-line definition: the tree, a group, recent rows, failed.
   - Do not retire "All agents" or "agent view": today's nav still has them.

### Profiles

7. [`.design-desk/dam/PROFILE.md`](../../../.design-desk/dam/PROFILE.md), "Reading the shell" and "Main screens": the shell has two left navs, which switch chooses, and where the tree's code lives.
   [`.design-desk/dam/profile.json`](../../../.design-desk/dam/profile.json): add the tree's main components beside "Sidebar agent row", and its folder to the path map.
8. [`.quality-inspector/qi-profile-dam/SKILL.md`](../../../.quality-inspector/qi-profile-dam/SKILL.md): a short note for testers that an Internal Feature replaces the left nav with a tree, that it is off by default, and that the journeys test today's nav.
   Add no journey and change no helper: the default nav did not change.

### What this slice does not write

- No feature file under `packages/e2e/acceptance/features/`.
  The tree is an internal prototype that is off by default; its spec is written when it leaves internal.
  If the reviewer asks for one, it is a separate decision for the person who owns the issue.

## Acceptance criteria

- [ ] Every rule the README lists under "Decisions every sub-issue assumes" that a user or an operator can observe is stated on an architecture page.
- [ ] No page still says something the code no longer does: `git grep` the terms "Pinned section", "newest activity", "agent view" and "unread" in `docs/` and settle each hit.
- [ ] No page links or names an ADR or this plan folder.
- [ ] `mise run fix:markdown` changes nothing.
- [ ] The Design Desk profile names the tree and its folder.
- [ ] The Quality Inspector profile tells a tester the tree exists and is off by default.

## Smoke test

```sh
mise run fix:markdown
mise run check
```

`mise run check` runs every package's checks and the repository's document checks.
Then read the changed sections of `home-feed.md` once against the running tree on the local cluster, rule by rule.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
