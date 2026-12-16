# 05 — Publish check and agent guidance

**Depends on:** 04-the-pages-operations
**Part of:** Page conversations — see [README](./README.md)

## Context

The operations work, but no agent knows them, and the publish check does not know them either.
The owner decided that the page draws the chat, so the agent's guidance is what makes a good chat: it gets the operations and one full example to copy.
This slice teaches the publish check the new calls and writes the guidance.

## Implementation plan

Apply the `/typescript-engineering` skill for the scanner and the check.

1. **The scanner.**
   In `packages/api-server/src/modules/artifact-library/infrastructure/page-script-scanner.ts`, add `conversation` and `conversations` to `BRIDGE_NAMES`, so the rule about another name for the window covers them.
   In the branch that handles `request`, `sendPrompt` and `whoami`, record a use of either call in a facts field of its own.
2. **The check.**
   In `packages/api-server/src/modules/artifact-library/domain/page-check.ts`:
   - A conversation call never refuses a version.
     It does not count as "loads from the Agent when it opens" either: a page whose only call at load is `conversation(...).open()` shows its chat as unavailable in a snapshot, which is correct.
   - Add one warning when a page uses a conversation: that chat works for the owner in the app on a sealed page only, and that the page must show something useful when `open` rejects.
   - Add the two names to the message that lists the bridge calls.
3. **The skill.**
   In `packages/agents/base/rootfs/app/working-dir/.agents/skills/platform-artifacts/SKILL.md`, add a section "A chat in the page" after the section on prompts.
   It says, in the skill's own style:
   - when to use a conversation and when a blind `sendPrompt` is enough;
   - the operations and the events, from the README's contract;
   - where it works and the refusal reasons, with what a page shows for each;
   - that a conversation is separate from the chat beside the page and from a blind prompt's Session, also under the same name;
   - that the page gets text and step titles, never a step's result, and that the agent changes page data to show data;
   - that the owner reads everything the agent writes in such a conversation;
   - that an approval is answered in the app, and the page only shows that the reply waits;
   - one complete, working example: a chat with a message list that renders the growing reply, step lines, the queue, a Stop control, the history on open with "load earlier", and the unavailable state.
     The example uses no outside library, so it works on a sealed page.
   Update the list of bridge calls near the publish check section of the skill.
   Run `mise run fix:skill-manifest`; the manifest in `packages/agents/base/rootfs/usr/local/share/dam-skill-manifest.json` gets one new hash.
4. **The CLI.**
   If the help text of `dam artifact create` and `update` in `packages/cli/src/modules/artifact/commands/` lists what an interactive page can do, add the conversation in one sentence.
5. **The spec.**
   Add the Example "A page that uses a conversation is published with a warning" under the Rule for the publish check, in the feature file where the other publish check Examples are.

## Acceptance criteria

- [ ] A page that calls `platform.conversation` or `platform.conversations` is published, with the new warning.
- [ ] A page whose only call to the agent at load is a conversation's `open`, and that reads no page data, is not refused for that.
- [ ] A page that reaches the two calls through another name for `window.platform` gets the same finding as for the other bridge calls.
- [ ] The skill's example, pasted as an interactive artifact, gives a working chat on a sealed page with no blocked notice.
- [ ] `mise run check:skill-manifest` passes.
- [ ] An agent on the base image, asked for "a page with a chat", builds it with `platform.conversation` and not with a blind prompt and polling.

## Smoke test

Run `mise run //packages/api-server:check`, `mise run //packages/api-server:test`, `mise run //packages/cli:check`, `mise run check:skill-manifest`, `mise run check:markdown` and `mise run check:comment-types`.
On the local cluster, rebuild the agent image (`mise run cluster:build -- agents`, and stage it for the host runner on a Mac), then ask an agent for a page with a chat and use it.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
