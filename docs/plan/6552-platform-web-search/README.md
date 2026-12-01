# Platform web search

> Working plan — temporary, committed on the feature branch.
> Deleted once the feature ships.

**Issue:** https://github.com/dam-agents/dam/issues/6552

## Goal

An agent with Web search control on can search the web again, on every harness, and its owner decides about each search.
Today the control can hold only a search that a harness sends through the Messages API.
A search that a model provider runs inside its reply is refused since #7012, so a Codex agent with the control on has no search at all.

The platform gets its own `web_search` tool.
The api-server runs the search with a search key that the install owns, so the api-server can check the agent's rule and wait for the owner before the query leaves.
The owner sees the same web search approval as today, with the same four answers.
Each search is written to the spend ledger.

An install with no search key behaves as it does today.

## Approach

Read [`docs/architecture/web-search-control.md`](../../architecture/web-search-control.md) first, then [`slack-owner-requests.md`](../../architecture/slack-owner-requests.md) (the shared decision, approve once) and [`spend-limits.md`](../../architecture/spend-limits.md).

**Where the search runs.**
The tool is a platform MCP tool on `platform-outbound` (`packages/api-server/src/apps/harness-api-server/mcp-endpoint.ts`).
Calls to that server skip the gateway's ext_authz check by design, so the rule check and the approval wait happen in the tool's handler.
The handler calls Tavily's search API from the api-server with the install's key.
The agent machine never holds the key and never talks to Tavily.

**When the tool exists.**
The tool is registered for an agent only when both hold: the agent's `spec.webSearchControl` is true, and the install has a search key.
There is no feature flag.

**The decision.**
The handler follows the same steps as phase 1's gate (`modules/approvals/services/web-search-gate.ts`), in the same order:

1. The agent's Web Search Rule: `allow` runs the search, `deny` refuses.
2. A child agent in open mode with no rule is refused.
3. An earlier "Allow once" for the same query is used up.
4. The shared hold decision (`routeHold`) says hold or refuse: a scheduled run and a channel turn nobody attends are refused, and an addressed Slack turn of an owner with Slack requests waits.
5. A waiting approval for the same query is joined, or a new `web_search` approval is filed.
6. The handler waits for the verdict.

**The wait.**
A tool call cannot wait 30 minutes: the request has to end under Node's 300 s timeout.
The handler waits at most 240 s (as `await_subagents` does), sends a progress notification every 20 s, and then returns "still waiting; call again with the same query".
The approval stays pending for the whole hold window (`config.approvalHoldSeconds`, 30 minutes by default).
A repeat call with the same query joins it.
An "Allow once" given after the call returned is used by the next call with that query, inside the hold window.

**The approval.**
A platform search is a `web_search` approval with one new payload field that marks it as a platform search.
Every surface shows it as today's web search approval, without the sentence about two more queries: the platform runs exactly the approved query.

**The result.**
Up to 8 results, each a title, a URL and a short snippet.
The tool takes the query only: no site limits, no page text.
A refusal is an MCP error result with a reason sentence, so the agent keeps working.

**Native search with a key.**
On an install with a key, an agent with the control on searches only through the platform tool.
The gateway refuses a Messages call's native search as a failed search whose text names the platform tool, and Claude Code starts without its built-in WebSearch.
On an install with no key, phase 1's hold of the Messages search stays.

**Spend.**
Each search that reached Tavily is one ledger entry with one web search at the install's price per search.
The default price is Tavily's public list price, and the operator can override it.
There is no quota.

**The security log** never records the query text.

### Contracts shared by the sub-issues

| Thing                    | Value                                                                                                                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Helm values              | `apiServer.webSearch.apiKey` (default `""`), `apiServer.webSearch.pricePerSearch` (dollars, default = Tavily list price)                                                                          |
| Env on the api-server    | `WEB_SEARCH_API_KEY` (from the credentials Secret), `WEB_SEARCH_PRICE_PER_SEARCH`                                                                                                                 |
| Config                   | `webSearchApiKey: string \| null`, `webSearchPricePerSearch: number`                                                                                                                              |
| Search port              | `WebSearchProvider { search(query: string, signal: AbortSignal): Promise<WebSearchResult[]> }`, `WebSearchResult { title: string; url: string; snippet: string }` in `modules/web-search/domain/` |
| Hold service             | `PlatformSearchHold.decide(input): Promise<{ kind: "allow" } \| { kind: "refuse"; reason: WebSearchRefusalReason } \| { kind: "waiting" }>` in `modules/approvals/services/`                      |
| Payload marker           | `WebSearchPayload.platform?: true` in `packages/api-server-api/src/modules/approvals/types.ts`                                                                                                    |
| Approval key             | `query:<sha256 of the query>`, the same shape the gate uses                                                                                                                                       |
| Tool                     | `web_search`, input `{ query: string }` (1–400 characters)                                                                                                                                        |
| Env on the agent machine | `PLATFORM_WEB_SEARCH_TOOL=1` when the control is on and the install has a key                                                                                                                     |
| Spend entry              | connection id constant `platform-search`, `webSearches: 1`                                                                                                                                        |

## Sub-issues

| #     | Title                                     | Scope                                                                                                            | Depends on |
| ----- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------- |
| 01 ✅ | Search key and Tavily client              | Helm value, Secret, config, the `WebSearchProvider` port and its Tavily adapter                                  | —          |
| 02 ✅ | Hold for a platform search                | `PlatformSearchHold` in the approvals module: rule, allow once, shared hold decision, join, bounded wait         | —          |
| 03 ✅ | The `web_search` tool                     | The tool handler, its registration per agent, composition, progress, refusal texts                               | 01, 02     |
| 04 ✅ | Native search off with a key              | Gateway refuses the Messages search with a key; `PLATFORM_WEB_SEARCH_TOOL`; Claude Code starts without WebSearch | 03         |
| 05 ✅ | Spend for a platform search               | Price config, one ledger entry per search                                                                        | 03         |
| 06    | Texts, docs, decision record, live checks | Settings card, approval copy without the follow-up note, architecture pages, ADR, harness checks                 | 03, 04, 05 |

```mermaid
graph LR
  A[01 key + client] --> C[03 tool]
  B[02 hold] --> C
  C --> D[04 native search off]
  C --> E[05 spend]
  D --> F[06 texts + docs]
  E --> F
```

## Conventions & glossary

- **Web Search Control**, **Web Search Rule**, **Approval**, **Verdict**: as in [`docs/ubiquitous-language.md`](../../ubiquitous-language.md).
- **Platform search**: a search the api-server runs for the `web_search` tool.
- **Native search**: a search a harness asks the model provider to run (Messages `web_search_<date>` tool, Responses `web_search`, chat `web_search_options`).
- **Search key**: the install-owned key of the search provider.
  Code and Helm name the capability (`webSearch`), not the vendor; only the adapter file and the operator docs say Tavily.
- Server-side TypeScript follows `/typescript-engineering`; UI follows `/react-ui-engineering`.
- Comments follow [`docs/guidelines/comment-guidelines.md`](../../guidelines/comment-guidelines.md); run `mise run check:comment-types` after each slice.
- Never hardcode the brand.
  Never link an ADR from code or docs.
- The search key is a secret: it reaches the api-server only through the credentials Secret, and no log line, error text or test fixture carries a real key.
- Do not start the local cluster without asking the user.
  Start heavy builds as `taskpolicy -b nice -n 20 mise run …`.
- Commits: `git commit -s`, Conventional Commits, no assistant attribution lines.

## Whole-feature smoke test

On a local install with a search key (the user puts the key into their local values; it is never committed):

1. Agent with the control off: its tool list has no `web_search` platform tool, and its harness searches as before.
2. Turn the control on, rule "Ask each time".
   In a Claude Code chat ask for a web search: the agent calls the platform tool, the chat and Home show "Allow this web search?"
   with the query and no sentence about more queries.
   "Allow once" returns results with titles and links.
3. Ask again and do not answer for more than 4 minutes: the tool returns "still waiting", the agent calls again, and an answer then applies.
4. "Always allow web search": the next search runs without asking.
   "Always deny web search": the next search fails with a reason and the agent goes on.
5. The same in a Codex chat: Codex has no built-in search and uses the platform tool.
6. A scheduled run with rule "Ask each time": the search is refused as unattended.
7. The owner's spend shows the searches at the configured price.
8. The api-server's security log has `web_search.decision` lines with no query text.
9. Remove the key and reinstall: the tool is gone, and a Claude Code search is held as in phase 1.

## Delivery

Each sub-issue is one atomic commit.
The whole feature lands as a single PR for https://github.com/dam-agents/dam/issues/6552.
