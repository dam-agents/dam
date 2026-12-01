# 03 — The `web_search` tool

**Depends on:** 01-search-key-and-client, 02-platform-search-hold
**Part of:** Platform web search — see [README](./README.md)

## Context

This slice gives the agent the tool: a platform MCP tool that asks the hold of slice 02 for a decision and then runs the search with the client of slice 01.
After it, an agent with the control on, on an install with a key, can search through the platform.

## Implementation plan

Apply `/typescript-engineering`.

1. **The search service.**
   New file `packages/api-server/src/modules/web-search/services/platform-search.ts`: `createPlatformSearch({ hold, provider, recordSearch? })` with one method.

   ```ts
   search(input: { identity; query; sessionId; waitMs; signal; onWaiting? }): Promise<
     | { kind: "results"; results: WebSearchResult[] }
     | { kind: "refused"; reason: WebSearchRefusalReason }
     | { kind: "waiting" }
     | { kind: "failed"; cause: "rejected" | "unavailable" | "timeout" }
   >
   ```

   It calls `hold.decide`, and on `allow` calls `provider.search`.
   The web-search module must not import the approvals module's internals: declare the hold as a port in `modules/web-search/domain/` (or pass the function type) and wire the approvals service to it in `bootstrap.ts`.
   `recordSearch` is the spend hook of slice 05; leave it an optional dependency that nothing sets yet.
   A provider failure after an approved "Allow once" has used the approval up; that is accepted, and the failure text tells the agent to try again.

2. **The tool.**
   New file `packages/api-server/src/modules/web-search/mcp-tools.ts`: `registerWebSearchTool(server, deps)`, in the style of `modules/approvals/mcp-tools.ts`.
   - Name `web_search`, input `{ query: z.string().trim().min(1).max(400) }`.
   - Description, for the model: what it returns (up to 8 results: title, URL, snippet), that the agent's owner may have to approve the search, that "still waiting" means "call again with the same query, unchanged", and that page content is fetched separately.
   - Wait: `PLATFORM_SEARCH_WAIT_MS = 240_000` with the comment that `SUB_AGENT_WAIT_MS` carries (`sub-agent-tools.ts:38–44`); `waitMs` is injectable for tests.
   - Signal: `requestSignal ? AbortSignal.any([extra.signal, requestSignal]) : extra.signal`, as `await_subagents` builds it (`sub-agent-tools.ts:917`).
   - Progress: when `extra._meta?.progressToken` is set, send `notifications/progress` every 20 s while waiting ("Waiting for the owner's answer to this web search").
     Take the heartbeat out of `sub-agent-tools.ts` into a shared helper under `packages/api-server/src/core/` only if that is a small move; otherwise write the few lines here.
   - Results: `json({ results })`.
   - `waiting`: `textResult` saying the owner has not answered yet, the request is still open, call `web_search` again with the same query to keep waiting, or go on without the search.
   - `refused`: `errorResult` with a text per reason.
     Add tool-shaped texts beside `webSearchRefusalText` in `modules/approvals/domain/web-search-refusal.ts`, or reuse its per-reason sentences if they read correctly without "egress gateway"; one source for the per-reason sentences either way.
   - `failed`: `errorResult` — "The search service did not answer" / "refused the query" — with no provider text.

3. **Per-agent registration.**
   In `mcp-endpoint.ts`:
   - Add an optional `webSearch?: { search(query, extra) … }` (or the narrow deps the tool needs) to `McpSessionDeps` (lines 218–264) and register the tool when it is set, beside the other module registrations (lines 1954–1980).
   - Add `webSearchFor?: (agentId: string, owner: string) => Promise<… | null>` to `MountMcpDeps` (lines 1997–2044) and resolve it in the per-request `Promise.all` (lines 2086–2141) with the same `.catch()` that logs and serves without the tool.
   - The session id comes from the session ref the endpoint already resolves (`sessions.byRef`, lines 1906–1923); a failed lookup gives `null`, and the hold then treats the run as not scheduled only if the gate does the same for a missing session id.
     Check the gate (`scheduledWebSearch` is passed only when a session id exists) and keep the two alike.

4. **Composition.**
   - `apps/harness-api-server/app.ts`: add `webSearchFor` to `HarnessApiServerAppDeps` (lines 100–146) and pass it to `mountMcpRoutes` (lines 327–378).
   - `bootstrap.ts` (`harnessDeps`, about lines 3365–3400): when `webSearchProvider` is non-null, `webSearchFor` reads the agent's control with the reader the gate uses (`agentsRepo.get(agentId)?.spec.webSearchControl === true`, line 2575), resolves the identity with `egressIdentity.resolve(agentId)` (line 2549), and returns the tool's deps bound to `approvals.platformSearchHold` and the provider.
     With no provider it is `undefined`, so no agent gets the tool.
   - A sub-agent inherits the control (agents-service.ts:1639), so it gets the tool, and its approval names the parent as the gate's does.

5. **Tests that exist.**
   `mcp-endpoint-stateless.test.ts` mounts the routes with fakes; extend its fakes only as far as the new optional dep needs.

**Exception to "no new tests":** add `packages/api-server/src/__tests__/unit/web-search-mcp-tool.test.ts` in the style of `sub-agent-await.test.ts` (fake `server` capturing handlers, small `waitMs`): results shape, each refusal as an error result, `waiting` text, provider failure, a progress notification sent when a token is given, and the tool absent when the control is off or there is no provider.

## Acceptance criteria

- [ ] With the control on and a provider, the agent's `platform-outbound` tool list has `web_search`; with either missing it does not.
- [ ] Rule `allow` returns results without an approval; rule `deny` returns an error result with the rule's reason.
- [ ] With no rule, the call files one `web_search` approval with `platform: true` and returns results after "Allow once".
- [ ] A call that waits past the cap returns the "still waiting" text as a normal result, not an error.
- [ ] The tool request always ends inside 300 s.
- [ ] No tool text carries the provider's raw error, and no log line carries the query.
- [ ] `modules/web-search` imports nothing from `modules/approvals` internals.

## Smoke test

```sh
mise run //packages/api-server:check
mise run //packages/api-server:test
mise run check:comment-types
```

Manual, when the user has agreed to start the local cluster and has put a search key into their local values: turn the control on for an agent, ask it in a Claude Code chat to call the platform `web_search` tool for a query, answer "Allow once" on Home, and see results in the chat.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
