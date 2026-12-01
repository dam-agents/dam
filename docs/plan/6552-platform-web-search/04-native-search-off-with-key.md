# 04 — Native search off with a key

**Depends on:** 03-web-search-tool
**Part of:** Platform web search — see [README](./README.md)

## Context

On an install with a search key, an agent with the control on has one way to search: the platform tool.
Two searches with two approval behaviors would confuse the owner, and the native search costs the provider's price outside the search spend.
So the gateway refuses the Messages API's native search too, and Claude Code starts without its built-in WebSearch.
On an install with no key nothing changes: phase 1's hold of the Messages search stays.

## Implementation plan

Apply `/typescript-engineering` for the server parts.

1. **The gate.**
   In `modules/approvals/services/web-search-gate.ts`, add a dependency `platformSearch: boolean` (the install has a provider).
   After the `provider-search` branch (about line 170) and before the rule is read: when `platformSearch` is true and the request is a Messages search, refuse.
   - Add a reason `"platform-tool"` to `WebSearchRefusalReason` and a sentence to `webSearchRefusalText` in `domain/web-search-refusal.ts`: the platform's own `web_search` tool is the way to search on this agent.
   - Use `refusedWebSearch`, so the Messages call gets the failed-search reply (HTTP 200) and the agent keeps working.
   - Log `web_search.decision` deny with reason `platform-tool`.
   - Wire the flag in `bootstrap.ts` where the gate's ports are built (lines 2575–2579): `platformSearch: webSearchProvider !== null`.
   - Extend `ext-authz-web-search.test.ts` and `web-search-refusal.test.ts` with the new branch and that the no-key path is unchanged.
2. **The fact for the agent machine.**
   In `modules/runtime-delivery/services/builtin-contributions.ts` (line 10 and lines 47–55), add `WEB_SEARCH_TOOL_ENV = "PLATFORM_WEB_SEARCH_TOOL"` and contribute it with placeholder `"1"` when `contributionOpts.webSearchTool` is true.
   In `services/state-builder.ts` (lines 65–90) compute it as "control on and the install has a provider"; pass the provider fact through `runtime-delivery/compose.ts` (lines 150–162) from `bootstrap.ts`.
   Extend `agent-web-search-control.test.ts` (lines 53–75).
   The env reaches the machine as `PLATFORM_WEB_SEARCH_CONTROL` does, so the same restart rules apply; say so in the docs slice.
3. **Claude Code starts without WebSearch.**
   Managed settings are a static file, so the removal has to happen at launch.
   - In `packages/agents/claude-code/rootfs/usr/local/bin/harness-claude` (the wrapper every chat launch goes through) and in `harness-terminal`, add `--disallowedTools WebSearch` when `PLATFORM_WEB_SEARCH_TOOL` is set.
     Put the test of the env in one sourced helper under `/usr/local/lib/`, as `codex-web-search.sh` does for Codex.
   - Verify with the pinned Claude Code CLI that the flag removes the tool from the model's tool list in both paths (the ACP adapter passes its own arguments to `harness-claude`; confirm a repeated or merged `--disallowedTools` works).
     If the flag does not hold on the adapter path, fall back to the adapter's own option for disallowed tools, and record what was found in the pull request.
   - Keep the `PreToolUse` hook in `managed-settings.json` as it is: with a key the tool is gone, and with no key the hook still answers for phase 1.
   - Add a launch test beside `packages/agents/.mise/tasks/test/claude-web-search-prompt`, in its style, that the launch line carries the flag exactly when the env is set.
     This is a new test by exception: a launch script has no other check.
   - Update `packages/agents/claude-code/README.md` (lines 17–27).
4. **Codex.**
   Nothing to do: `codex-web-search.sh` already turns its search off on `PLATFORM_WEB_SEARCH_CONTROL`.
5. **An older image.**
   An agent whose image predates the launch change still asks for the native search; the gateway's failed search then names the platform tool, and the tool is in its tool list.
   No extra code; state it in the docs slice.

## Acceptance criteria

- [ ] With a provider, a Messages call with the native search tool from an agent with the control on gets the failed-search reply that names the platform tool, whatever the agent's rule.
- [ ] With no provider, `ext-authz-web-search.test.ts`'s phase 1 cases pass unchanged.
- [ ] `PLATFORM_WEB_SEARCH_TOOL=1` is delivered exactly when the control is on and the install has a provider.
- [ ] With the env set, Claude Code's tool list has no `WebSearch` in a chat and in the terminal; with it unset, the launch line is unchanged.

## Smoke test

```sh
mise run //packages/api-server:check
mise run //packages/api-server:test
mise run //packages/agents:check
mise run //packages/agents:test:claude-web-search-prompt
mise run check:comment-types
```

Run the new launch test by its task name as well.

Manual, on the local cluster with the user's agreement: with the control on and a key, ask Claude Code "Which web search tools do you have?" in a new chat; it names only the platform tool.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
