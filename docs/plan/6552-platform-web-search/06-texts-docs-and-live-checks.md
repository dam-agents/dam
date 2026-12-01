# 06 — Texts, docs, decision record, live checks

**Depends on:** 03-web-search-tool, 04-native-search-off-with-key, 05-search-spend
**Part of:** Platform web search — see [README](./README.md)

## Context

The feature works after slices 01–05, but every text still describes phase 1.
This slice makes the settings card, the approval views and the documentation say what is true now, records the decision, and checks the harnesses in a running agent.

## Implementation plan

Apply `/react-ui-engineering` for `packages/ui`, `/typescript-engineering` for the server texts, and [`docs/guidelines/documentation-guidelines.md`](../../guidelines/documentation-guidelines.md) for every page.

1. **The approval, without the follow-up sentence.**
   A platform approval (`payload.platform === true`) must not show "the search can also run up to 2 more queries".
   - UI: `packages/ui/src/modules/home/lib/approval-copy.ts` (lines 204 and 225, `approvalReason`).
   - Slack: `modules/approvals/services/owner-request-ports.ts` (lines 305–312, `followUps`) and `modules/channels/domain/owner-request-cards.ts` (`followUpLine`, line 632).
   - CLI: `packages/cli/src/modules/approval/commands/outcome.ts` (lines 56–76), if it prints the sentence.
   - Everything else (title, query line, the four answers, the expired note) stays.
   - Extend `web-search-approvals.test.ts` and the Slack card tests that cover the follow-up line.
2. **The settings card.**
   The card has to say different things on an install with and without a key, so the UI needs the fact.
   - Add `platformSearch: boolean` to `WebSearchStateView` (`packages/api-server-api/src/modules/web-search/types.ts`) and fill it in the web-search service from "the install has a provider".
   - `packages/ui/src/modules/web-search/components/web-search-control-card.tsx` (lines 69–75) and `packages/api-server-api/src/modules/web-search/copy.ts`:
     with a key, the description says that the agent searches through the platform's own search, each search waits for the owner, and the harness's own search is off;
     with no key, today's text stays.
   - `packages/ui/src/modules/web-search/lib/rule-choice.ts` (lines 5–25): "Scheduled and channel runs refuse it" is no longer the whole truth since the shared hold decision; align the sentence with [`slack-owner-requests.md`](../../architecture/slack-owner-requests.md).
   - Name a harness in a text only after step 6 verified it.
   - Update `web-search-control-card.test.ts`.
   - A changed card is a web UI change: capture screenshots of both states for the pull request.
3. **Agent-facing text.**
   - `packages/agents/base/rootfs/etc/AGENTS.md`: only if the tool's own description is not enough; a tool that is absent for most agents should not be promised to all.
     Prefer no change, and say so in the pull request.
   - `.agents/skills/dam-agent-creator/references/platform-dam.md` (lines 55–70): add `web_search` with its condition.
4. **Architecture pages.**
   - `docs/architecture/web-search-control.md`: a new section on the platform search (where it runs, when the tool exists, the decision order, the bounded wait and the repeat call, the late "Allow once", results, what the security log holds); rewrite "Overview", "The harness's own question" and "Limits" for the two kinds of install; state the older-image case of slice 04 and "recorded, not limited" of slice 05.
     Bump `Last verified`.
   - `docs/architecture/spend-limits.md`: the platform search entry, its price, the `platform-search` connection.
   - `docs/architecture/runtime-delivery.md` (line 114): `PLATFORM_WEB_SEARCH_TOOL`.
   - `docs/architecture/slack-owner-requests.md`: the web-search row for a platform search, if the page describes the follow-up line.
   - `docs/architecture/security-and-credentials.md`: the search key among install-owned credentials, and what leaves the cluster (the query text, to the search provider); bump `Last verified` (this also settles the suggestion carried from #7012).
   - `docs/ubiquitous-language.md` (lines 249–257): "Platform search", and the Web Search Control entry.
   - `docs/configuration.md`: the price value beside the key entry of slice 01.
   - `packages/agents/codex/README.md`: move `## Web search` after the whole Telemetry section (carried from #7012) and say that the agent searches through the platform tool on an install with a key.
   - Run `mise run fix:markdown`.
5. **Decision record.**
   Use the `adr` skill: the platform runs web searches itself with an install-owned key, as a platform tool, so that the owner's rule and approval apply on every harness.
   Alternatives to record: a sandbox tool that calls the provider through the gateway; a managed Connection to the provider's hosted MCP server; holding provider-run searches (impossible); a per-user quota.
   No code or doc links the ADR.
6. **Live checks.**
   Ask the user before starting the local cluster; the user puts the key into their local values.
   - Run the README's whole-feature smoke test with Claude Code and Codex.
   - For Bob, Pi, Copilot and Hermes: with the control on, does the harness see and call the platform `web_search` tool, and does it still have a native search of its own?
     Write the result per harness into the pull request; a harness that still searches natively through an uncovered path goes into the page's "Limits".
   - Capture the screenshots of step 2 and of an approval in the chat.
7. **Profiles.**
   - `.quality-inspector/qi-profile-dam/SKILL.md` (line 89): update the web-search line if the approval a tester sees changed.
   - `.design-desk/dam/`: no screen moved; confirm and leave it.
8. **Release note text** claims the feature only after the real-key run of step 6 passed.

## Acceptance criteria

- [ ] A platform approval shows no follow-up sentence in the UI, in Slack and in the CLI; a phase 1 approval still shows it.
- [ ] The settings card's text is true on an install with a key and on one without.
- [ ] Every sentence in the changed pages is true of the merged code; `git grep` for "Scheduled and channel runs refuse", "has none while this is on" and `WEB_SEARCH_HARNESSES` leaves no stale hit.
- [ ] `Last verified` is today's date on each changed architecture page.
- [ ] The decision record exists and nothing links it.
- [ ] The pull request lists, per harness, what the live check found, and carries the screenshots.

## Smoke test

```sh
mise run check
mise run test
mise run check:comment-types
mise run fix:markdown
```

Then the whole-feature smoke test of the [README](./README.md) on the local cluster, with the user's agreement.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
