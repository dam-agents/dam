# 08 — Docs

**Depends on:** all
**Part of:** Session Controller — see [README](./README.md)

## Context

The architecture pages describe per-lease transcripts, the idle forget and the tail swap; they must describe the controller.

## Implementation plan

1. `docs/architecture/sessions.md`: the Session Controller, the states, the lease as a pipe, prompts in the log on acceptance, moves that keep the queue.
2. `docs/architecture/session-loading.md`: catch-up by address, warm transcripts under a budget, the cold-open check; the swap section goes.
3. `docs/architecture/persistence.md` and `docs/ubiquitous-language.md`: Session Controller, Address, Epoch, Send record.
4. Delete `docs/plan/7427-session-controller/`.
5. Run `mise run //docs:check` and `mise run //:check:markdown`.

## Acceptance criteria

- [ ] Every architecture page this change touches describes the code as it is.
- [ ] The plan folder is gone and the `Plan check` job passes.
- [ ] `mise run check` passes.

## Smoke test

`mise run //docs:check` and `mise run //:check:markdown`.
