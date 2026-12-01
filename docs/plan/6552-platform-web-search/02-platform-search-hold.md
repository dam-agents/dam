# 02 — Hold for a platform search

**Part of:** Platform web search — see [README](./README.md)

## Context

Phase 1's gate (`createWebSearchGate`) decides about a model call: it takes an ext_authz identity, a request body and a path, and answers with an HTTP-shaped refusal.
A tool call needs the same decision in another shape: a query in, and "allow", "refuse with a reason" or "still waiting" out, with a wait that ends before the tool request times out.
This slice adds that decision to the approvals module.
Nothing calls it yet.

## Implementation plan

Apply `/typescript-engineering`.
Read `modules/approvals/services/web-search-gate.ts` (lines 171–369) and `services/tool-call-hold.ts` (lines 114–371) first: the new service is the gate's decision with the tool-call hold's outcome shape.

1. **Payload marker.**
   In `packages/api-server-api/src/modules/approvals/types.ts` (`WebSearchPayload`, line 95), add `platform?: true` with a comment that says what it means for a reader of the approval: the platform runs exactly this query, so there are no follow-up queries.
   Update the payload's Zod schema wherever `WebSearchPayload` is parsed (search for `refusedIn` in the approvals module and the repository).

2. **The service.**
   New file `packages/api-server/src/modules/approvals/services/platform-search-hold.ts`.

   ```ts
   export interface PlatformSearchHoldInput {
     identity: EgressIdentity;        // ownerSub, agentId, own?
     query: string;
     sessionId: string | null;
     waitMs: number;                   // the tool's wait cap
     signal: AbortSignal;              // the tool request's signal
     onWaiting?: (approvalId: string) => void;
   }
   export type PlatformSearchHoldOutcome =
     | { kind: "allow" }
     | { kind: "refuse"; reason: WebSearchRefusalReason }
     | { kind: "waiting" };
   ```

   Steps of `decide`, in the gate's order:
   1. `rules.verdictOf(agentId)`: `allow` → allow, `deny` → refuse `rule`.
   2. `identity.own?.mode === "open"` → refuse `child`.
   3. `key = query:<sha256(query)>`; hash the query as the tool received it, as the gate hashes `request.query`.
   4. `takeAllowOnce` with `{ type: "web_search", key }` → allow.
      See step 3 below for the change it needs.
   5. `routeHold` with the attendee (`identity.own?.parentAgentId ?? identity.agentId`) and `scheduledWebSearch` when a session id is known.
   6. Find or insert the pending approval: `findActivePendingWebSearch({ agentId, key })`, else `insertPending` with payload `{ kind: "web_search", query: shownQuery(query), key, platform: true, … }` and the same `via*`/`forAgentId`/`refusedIn` fields the gate writes; emit `ApprovalRequested`.
      An existing row gets the gate's route raise and `clearRefusal` handling.
      Take these lines out of the gate into one shared function that both callers use; do not copy them.
   7. `routed.verdict === "refuse"` → refuse `unattended` or `released`, as the gate maps it.
   8. Publish the in-chat prompt frame (`buildWebSearchSynthFrame`) and call `onWaiting`.
   9. `waitForVerdict` with `signal: AbortSignal.any([input.signal, AbortSignal.timeout(waitMs)])`, the row's `expiresAt`, and the gate's `release` and `tracked` options.
   10. Map the result: `allow` → `consumeAllowOnce` then allow; `hold-abandoned` → `waiting` when the wait cap ended it, and also when the client went away (the row stays pending either way); `hold-released` → refuse `released`; expired → refuse `expired` and emit `ApprovalResolved` as the gate does; otherwise refuse `denied`.

3. **A late "Allow once".**
   `takeAllowOnce` (`services/allow-once.ts`) consumes a `web_search` allow-once only when the owner's allow-once outlives the client (Slack requests on).
   A platform search needs it always: the tool call that asked has usually returned "still waiting" before the owner answers.
   Extend `takeAllowOnce` so that the caller can ask for the `mcp_tool_call` behavior (consume while the approval's window has not ended) for a `web_search` shape, and pass that from this service only.
   The gate's behavior for a Messages search must not change.
   Check `consumeAllowOnce` in `approvals-repository.ts` for a type filter that needs the same extension.

4. **Security log.**
   Write the same events as the gate, `web_search.hold` and `web_search.decision`, with `surface: "mcp"`, `target: "platform-search"`, and the gate's `detail` fields (`basis`, `route`, `joined`, `decidedBy`, …).
   Do not add the query or its hash to the log.
   If the gate's `log` helper can serve both, share it.

5. **Composition.**
   In `modules/approvals/compose.ts` (`composeApprovalsSystem`, lines 166–237), build the service with the same `repo`, `bus`, `attendance`, `cardReach`, `waiters`, `releases`, `rules`, `sessions`, `holdSeconds` and `allowOnceOutlivesClient` the gate gets, and add it to the returned object as `platformSearchHold`.

6. **Verdict writers.**
   `approvals-service.ts` (lines 295 and 376) writes the rule on "Always allow / deny" by approval type, so a platform approval needs no change there.
   Confirm it, and confirm the sweeper expires the row like any `web_search` approval.

**Exception to "no new tests":** this is decision logic with no manual path until slice 03.
Add `packages/api-server/src/__tests__/unit/platform-search-hold.test.ts` beside `ext-authz-web-search.test.ts`, using the fakes in `__tests__/helpers/approvals-fakes.ts`: each rule, the open child, a new approval carries `platform: true`, a repeat call joins the same approval, the wait cap returns `waiting` and leaves the row pending, an allow-once given after `waiting` is used by the next call and only once, unattended and scheduled refusals, expiry.
Add one case to `ext-authz-web-search.test.ts` that the gate's allow-once behavior is unchanged.

## Acceptance criteria

- [ ] The service makes the same decision as the gate for the same rule, identity and attendance.
- [ ] A wait that reaches `waitMs` returns `waiting`, and the approval is still pending with its original expiry.
- [ ] A second call with the same query, while the approval is pending, files no second approval.
- [ ] An "Allow once" given after a `waiting` return lets exactly one later call with that query through, inside the hold window.
- [ ] The gate and the service share the find-or-insert code; `ext-authz-web-search.test.ts` passes unchanged apart from the added case.
- [ ] No security log line carries the query text.

## Smoke test

```sh
mise run //packages/api-server-api:check
mise run //packages/api-server:check
mise run //packages/api-server:test
mise run check:comment-types
```

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
