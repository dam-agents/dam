# 04 — Open-path report and docs

**Depends on:** 02-open-and-page-from-file, 03-staleness-and-rewrites
**Part of:** Session loading — see [README](./README.md)

## Context

**Done, with one deviation:** `sessions.md` was over its size budget on main already, so the loading path moved to a page of its own, `docs/architecture/session-loading.md`, linked from `sessions.md` and the architecture index.

Make every open say which path it took and how long the read took, so the budget (warm under 500 ms, cold under 1 s) and the rate of rebuilds can be watched in production, and document the loading path end to end.
agent-runtime has no tracer of its own; the api-server's relay spans from #6478 (`relay-spans.ts`, `relay.request` for `session/load` and `sessions.history`) are where an open is timed, so the runtime reports and the relay records.

## Implementation plan

Apply `/typescript-engineering`.

1. **Report** in `session-bootstrap.ts` / `session-transcript.ts`: every `session/load` answer and every `sessions.history` answer carries `_meta.platform.history = { source: "memory" | "file" | "provider" | "harness", readMs, bytesRead? }` (`bytesRead` from slice 01's reads).
   Add the schema to the platform meta in `packages/agent-runtime-api` (where `_meta.platform` of the load answer is declared, next to `clipped` / `forks` / `steering`).
2. **Record** in `packages/api-server/src/modules/…/relay-spans.ts` (from #6478): on the `relay.request` span of a `session/load` or `sessions.history`, set `history.source`, `history.read_ms`, `history.bytes_read` from the answer.
   #6478 matches answers by their JSON head only so a large answer is never parsed; read `_meta.platform.history` the same way (put it early in the answer's `_meta`), never by parsing the whole frame.
3. **Docs**, per `docs/guidelines/documentation-guidelines.md`, with `Last verified:` updated:
   - `docs/architecture/sessions.md` → **Session inside the machine**: the loading path, one place: warm (memory), cold (file tail), stale or missing (rebuild through provider, else harness), paging (memory, then file, then provider for a partial file), the first prompt rehydrating the harness, what makes a file stale, rewind cutting the file, Reload history.
     Replace the sentences slices 01–03 made untrue (the 2 MB "eviction floor", "Cursors die with the log", the reset refill).
   - `docs/architecture/persistence.md` → the `.platform/` list: the transcripts directory, what it holds, no byte cap, goes with its Session.
   - `docs/architecture/observability.md` → Relay traces: the `history.*` attributes.
4. Run the `/doc-drift` skill on the branch and fix what it reports.

## Acceptance criteria

- [ ] A `session/load` answer's `_meta.platform.history.source` is `file` for a cold open with a file, `memory` for a warm one, `provider` or `harness` for a rebuild.
- [ ] The relay's `relay.request` span for an open carries `history.source` and `history.read_ms`.
- [ ] `sessions.md` describes the loading path end to end, and no sentence in `docs/architecture/` still says the Session Transcript is not saved to disk or that older history is lost at eviction.
- [ ] `mise run check` (docs size and drift checks included) and `mise run test` pass.

## Smoke test

`mise run check`, `mise run test`.
On a local cluster with telemetry enabled: open a session warm, then after a Sleep; in the trace store, the two `relay.request` spans carry `history.source=memory` and `history.source=file`.
