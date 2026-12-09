# 04 — Catch-up by address, runtime

**Depends on:** 03-one-prompt-queue-per-agent
**Part of:** Session Controller — see [README](./README.md)

## Context

A client returning to a Session gets the newest tail and has to guess where it fits.
This slice gives every line an address and lets `session/load` ask for what follows an address, per the README's contract.

## Implementation plan

Apply `/typescript-engineering`.

1. `packages/api-server-api/src/modules/acp/types.ts`: the `since`, `address` and `epochChanged` fields of the contract.

2. `session-transcript.ts`: stamp each logged line with `_meta.platform.address` when it is sent; a streaming reply's chunks carry none.

3. `acp-runtime.ts`, the `session/load` case: parse `since`; the controller answers by address from memory, else from the file (`replay-log-store.ts` `readBefore` / a forward read from a position), then the reply in progress, then the state meta, then `address`.

4. Bump the Replay Log format to version 3 (`FORMAT_VERSION`) for the new line kinds; a version 2 file reads as absent and rebuilds once.

5. Runtime tests: since in memory, since past eviction (from the file), since with another epoch, since with a reply streaming, a prompt sent before the answer.

6. Decided while building it:
   - Every load answer carries `address`, the last whole line it sent, so a client that loads without `since` learns where it stands.
   - An address older than memory is caught up by a forward read of the file (`readAfter`) up to where memory starts, then memory; a read that fails, finds another epoch or would pass 16 MB answers with the newest tail and `gap: true`.
   - The format stays version 2: the new lines (queue records, turn starts) are additive and old readers skip them, so no Session rebuilds from its harness for them; a file written before them has no turn lines, which 07 treats as nothing to check.

## Acceptance criteria

- [ ] A load with a matching `since` replays exactly the lines after it, no more, no fewer, from memory or file.
- [ ] A load with another epoch replays the newest tail and says `epochChanged`.
- [ ] A load without `since` behaves as today.
- [ ] `mise run //packages/agent-runtime:test` and `mise run check` pass.

## Smoke test

`mise run //packages/agent-runtime:test`.
