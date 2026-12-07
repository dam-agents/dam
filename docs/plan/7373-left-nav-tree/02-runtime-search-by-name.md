# 02 — Search the session list by name

**Part of:** the left nav tree — see [README](./README.md)

## Context

The "more" list of slice 07 lets the user search an agent's sessions by name.
The search must also find sessions older than the attention record keeps, so it runs on the agent's own session list.
That list has paging and type filters today, and no text search.
This slice adds a `title` query to it.

## Implementation plan

Apply the `/typescript-engineering` skill.

1. In `packages/agent-runtime-api/src/modules/sessions/schemas.ts`, add `title` to `sessionListInputSchema`, exactly as the README pins it.
2. In `packages/agent-runtime-api/src/modules/sessions/session-query.ts`:
   - add `title?: string | null` to `QueriedSession`;
   - add one clause to `sessionMatchesQuery`: when the query has a `title`, keep the Session only when its title contains the text, compared in lower case.
     A Session with no title does not match.
3. Nothing else changes in the runtime: `pageSessions` in `packages/agent-runtime/src/modules/acp/domain/session-list.ts` already passes the whole query to `sessionMatchesQuery`.
   The title it matches is the one `fromEntry` resolves, so a renamed Session matches by its custom title.
4. Check the callers that build a `QueriedSession` by hand, and pass `title` where they pass the other fields.

The cursor does not change.
A search pages like any other filtered list, newest activity first.

## Acceptance criteria

- [ ] `sessions.list({ title: "release" })` returns only Sessions whose title contains "release".
- [ ] The match ignores case: "RELEASE" and "release" return the same Sessions.
- [ ] A Session the user renamed matches by its new name, not its old one.
- [ ] `title` combines with the other filters and with `after` and `limit`.
- [ ] A list call without `title` returns what it returned before.
- [ ] An Agent Editor with the `sessions` permission can call it: the query is part of `sessions.list`, which `packages/api-server/src/apps/api-server/agent-proxies/editor-runtime-access.ts` already allows.

## Smoke test

```sh
mise run //packages/agent-runtime-api:check
mise run //packages/agent-runtime:check
mise run //packages/agent-runtime:test
mise run check:comment-types
```

`packages/agent-runtime/src/__tests__/unit/session-list.test.ts` already covers `pageSessions` and `sessionMatchesQuery`; it must stay green.

Then, on the local cluster, after `mise run cluster:build agents` and a restart of one agent, call the agent's `sessions.list` through the api-server's agent proxy with a `title` and check the result against the sessions you can see in the UI.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
