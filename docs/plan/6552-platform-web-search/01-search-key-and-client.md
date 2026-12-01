# 01 — Search key and Tavily client

**Part of:** Platform web search — see [README](./README.md)

## Context

The install owns one search key, as it owns the ImgBB key.
This slice brings the key from Helm to the api-server's config and adds the client that runs one search.
Nothing calls the client yet, so behavior does not change.

## Implementation plan

Apply `/typescript-engineering`.
Follow the ImgBB key's path step by step; it is the precedent.

1. **Helm value.**
   In `helm/values.yaml`, next to `apiServer.imgbbApiKey` (about line 1423), add `apiServer.webSearch.apiKey: ""` with a comment: what it enables, that the searches of every agent with Web search control on run on this key, and that an empty value leaves the feature off.
2. **Secret.**
   In `helm/templates/apiserver/credentials.yaml`, add `"WEB_SEARCH_API_KEY" (((.Values.apiServer.webSearch | default dict).apiKey) | default "")` to the `$credentials` dict.
3. **Deployment env.**
   In `helm/templates/apiserver/app.yaml`, next to the `IMGBB_API_KEY` block (about line 324), add a conditional `secretKeyRef` env `WEB_SEARCH_API_KEY`.
   Never a literal `value`.
4. **Render check.**
   In `helm/.mise/tasks/check/render` (about line 492), add `--set apiServer.webSearch.apiKey=k` to the run that sets every install token.
5. **Config.**
   In `packages/api-server/src/config.ts`, add `webSearchApiKey: z.string().nullable().default(null)` beside `imgbbApiKey` (line 319) and map `process.env.WEB_SEARCH_API_KEY` (line 545).
   An empty string must become `null`; check how `imgbbApiKey` treats `""` and do the same.
6. **Port.**
   New file `packages/api-server/src/modules/web-search/domain/search-provider.ts` with `WebSearchResult` and `WebSearchProvider` as in the README's contract table, plus `MAX_SEARCH_RESULTS = 8` and `MAX_SNIPPET_LENGTH` (about 500 characters).
   Add a `WebSearchProviderError` with a `kind` of `"rejected" | "unavailable" | "timeout"`, so the tool can tell the agent what happened without the provider's raw text.
7. **Adapter.**
   New file `packages/api-server/src/modules/web-search/infrastructure/tavily-search.ts`: `createTavilySearch({ apiKey, fetchImpl = fetch, timeoutMs = 20_000 }): WebSearchProvider`.
   - Read Tavily's API reference before writing it (https://docs.tavily.com); do not write the request from memory.
     Expected shape, to verify: `POST https://api.tavily.com/search`, `Authorization: Bearer <key>`, JSON body with `query`, `max_results`, basic depth, no answer and no raw content.
   - Parse the reply with a Zod schema that reads only `results[].title`, `results[].url` and `results[].content`.
     Drop a result whose URL is not `http(s)`; cut the snippet to `MAX_SNIPPET_LENGTH`; return at most `MAX_SEARCH_RESULTS`.
   - Combine the caller's signal with `AbortSignal.timeout(timeoutMs)`.
   - Map failures to `WebSearchProviderError`: 4xx → `rejected` (401/403/429 included), 5xx and network errors → `unavailable`, timeout → `timeout`.
     Log `web_search.provider_failed` with the status and the kind.
     Never log the key, the query or the reply body.
8. **Composition.**
   In `packages/api-server/src/bootstrap.ts`, build `const webSearchProvider = config.webSearchApiKey ? createTavilySearch({ apiKey: config.webSearchApiKey }) : null;` near the ImgBB construction (about line 2107).
   Nothing uses it until slice 03; if the linter refuses an unused value, defer this step to slice 03.
9. **Operator docs.**
   In `docs/configuration.md`, next to the ImgBB entry (about line 167), add the `apiServer.webSearch.apiKey` entry: where to get a key, and that query texts go to Tavily.
10. **Network.**
    Check whether a NetworkPolicy or mesh egress rule limits the api-server's outbound calls (search `helm/templates` for the api-server's egress policy and for how `api.imgbb.com` is reachable).
    If hosts are listed, add `api.tavily.com` under the same condition as the env var.

**Exception to "no new tests":** the adapter has no manual smoke path in this slice, and its reply parsing and error mapping are easy to get wrong.
Add `packages/api-server/src/__tests__/unit/tavily-search.test.ts` with a fake `fetchImpl` (the `fakeImgbb` helper in `slack-agent-persona.test.ts:239` shows the style): request shape, result mapping and limits, a non-http URL dropped, each error kind, the timeout.

## Acceptance criteria

- [ ] `helm template` with no `apiServer.webSearch.apiKey` renders no `WEB_SEARCH_API_KEY` anywhere.
- [ ] With the key set, the value is in the credentials Secret and the Deployment reads it by `secretKeyRef`.
- [ ] `config.webSearchApiKey` is `null` when the env var is absent or empty.
- [ ] The adapter returns at most 8 results of title, URL and snippet, and nothing else from the reply.
- [ ] No log line or error message carries the key, the query or the provider's reply text.
- [ ] The code outside the adapter file does not name the vendor.

## Smoke test

```sh
mise run //helm:check:render
mise run //packages/api-server:check
mise run //packages/api-server:test
mise run check:comment-types
```

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
