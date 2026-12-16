# 06 — Docs

**Depends on:** 01-feature-and-session-kind, 02-open-and-list, 03-the-follower, 04-the-pages-operations, 05-publish-check-and-agent-guidance
**Part of:** Page conversations — see [README](./README.md)

## Context

The feature is built.
This slice makes the architecture pages, the glossary and the QA profile say what is true now.
Follow `docs/guidelines/documentation-guidelines.md`, and never link or name an ADR.

## Implementation plan

1. **A page of its own.**
   `docs/architecture/interactive-pages.md` is close to the length limit of an architecture page, so page conversations get `docs/architecture/page-conversations.md`, as sealed pages did.
   Its sections: what a Page Conversation is; how one opens and who decides; how the app follows it and what a page may read; sending, the queue and Stop; approvals; where it does not work and what the page is told; guarantees; known limits; related pages.
   Guarantees to state:
   - a page reads only its own conversations, never another Session of the agent;
   - a page never gets a step's input or result, the agent's thinking, or a platform block of a prompt;
   - a conversation opens only for the artifact's owner, in the app, on a sealed page;
   - a page never answers an approval.
   Known limits to state:
   - page code holds what the agent wrote and the titles of its steps, and a sealed page can still open a new tab after a click until the new-tab change lands;
   - a page can send by itself, and only the agent's spend limit stops it;
   - the page draws the chat, so it can show text the agent never wrote; the Session in the app is the record;
   - reading a conversation wakes the agent;
   - viewers of a shared page and editors of a Shared Agent get no chat.
2. **Pointers.**
   - `interactive-pages.md`: one paragraph in "The bridge" and a line under Related.
     Correct the sentence that says a page's Session runs unattended, so it is clear that it holds for a blind prompt's Session.
   - `sessions.md`: name the new Session type where the kinds of Session are listed, if they are.
   - The sealed pages page: add page conversations to what makes the seal matter, under its known limits.
   - `features.md`: the new internal feature, where `sealed-artifacts` is listed.
   - `docs/architecture.md`: the new page in the index.
3. **The glossary.**
   In `docs/ubiquitous-language.md`, extend the **Artifact Bridge** entry with the two calls and where they work, and check that the **Page Conversation** entry of sub-issue 01 still matches the code.
4. **The profiles.**
   `.quality-inspector/qi-profile-dam/SKILL.md`: what a tester should know about a chat in a page, and how to turn both features on.
   `.design-desk/dam/PROFILE.md`: only if the notice for a waiting approval changed a main screen.
5. **The spec.**
   Check that `page-conversations.feature` has no `@todo` left, and that every `@skip` has its reason.

## Acceptance criteria

- [ ] Every sentence added is true of the code on this branch, not of a later step.
- [ ] `git grep` for "never reaches them" and "Nobody answers permission prompts" finds no place that now misdescribes a Page Conversation.
- [ ] No architecture page is over the length limit, and each prose sentence is on its own line.
- [ ] No page links or names an ADR.
- [ ] The glossary's Artifact Bridge entry lists the same calls as the shim.

## Smoke test

Run `mise run fix:markdown`, `mise run check:markdown` and `mise run //docs:check`.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
