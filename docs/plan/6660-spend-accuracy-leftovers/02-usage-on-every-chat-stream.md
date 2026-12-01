# 02 — Usage on every chat stream

**Part of:** Leftover spend accuracy work after live IBM LiteLLM prices — see [README](./README.md)

## Context

A Chat Completions stream reports its token counts only when the request asks for them with `stream_options.include_usage`.
Without counts, DAM estimates the call at the payer's most expensive call on that Connection; in one test that was $0.0138 for a call that LiteLLM billed $0.004.
The Model Router already adds `include_usage` when a streamed chat call has no `stream_options`, but it leaves a request that sends `stream_options` without it, or with `include_usage: false`.
This slice makes the Router ask for usage on every streamed chat call (D5).
A call that skips the Router keeps today's estimate.

## Implementation plan

Apply `/typescript-engineering`.

1. In `ensureStreamUsage` (`packages/agent-runtime/src/modules/model-router/domain/replay.ts`), return the body unchanged only when it is not a streamed `openai-chat` call or when `stream_options.include_usage` is already `true`.
   Otherwise set `include_usage: true` and keep every other field of `stream_options` the client sent.
2. Update the expectation in `packages/agent-runtime/src/__tests__/unit/model-router-dialects.test.ts` that pins a `stream_options` object passing unchanged.
3. Update the sentence in `docs/architecture/harness-config.md` (The Model Router, replay rules: "adds `include_usage` to a streamed chat completion …"): the Router sets `include_usage` on every streamed chat completion, also over a `false`, so its final chunk carries the usage; a client that sent `false` gets that one extra chunk with an empty `choices` list.

## Acceptance criteria

- [ ] A streamed chat call through the Router with no `stream_options`, with `stream_options: {}` or with `include_usage: false` reaches the provider with `include_usage: true`.
- [ ] Other `stream_options` fields the client sent reach the provider unchanged.
- [ ] A call that is not a streamed chat call reaches the provider unchanged.
- [ ] `mise run //packages/agent-runtime:test` and `mise run check` pass.

## Smoke test

1. Run `mise run //packages/agent-runtime:test`.
2. On the local cluster ([`cluster-ops`](../../../.agents/skills/cluster-ops/SKILL.md)) with an IBM LiteLLM Connection, from a shell terminal of the Agent, send a streamed chat call through `$PLATFORM_MODEL_ROUTER_URL/v1/chat/completions` with `"stream_options": {"include_usage": false}`.
   The last chunk carries `usage` with LiteLLM's `cost`.
   The call's `spend_calls` row is not estimated, and its `cost_micros` matches that `cost`.
3. Repeat with `"stream_options": {}`; the result is the same.

The implementing agent runs these steps, then prints a short manual guide so the user can repeat step 2 by hand.
