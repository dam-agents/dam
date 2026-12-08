# 02 — Session states

**Depends on:** 01-one-transcript-per-agent
**Part of:** Session Controller — see [README](./README.md)

## Context

A Session's state is a combination of about twenty flags with no names, and a frame or a prompt can create a log with no history.
This slice adds the Session Controller with the two state machines and the event table from the README, and makes loading the only way a log comes into being.

## Implementation plan

Apply `/typescript-engineering`.

1. `packages/agent-runtime/src/modules/acp/domain/session-states.ts` (new, pure): the Session states (Unknown, Loading, Ready, Rewriting, Deleted), the harness states (Closed, Opening, Open), and a transition function per event of the README's table that returns the next state and the effects to run.
   An event a state cannot meet returns a fault.

2. `packages/agent-runtime/src/modules/acp/services/session-controller.ts` (new): one per agent, built in `compose.ts`.
   It holds the state per Session, owns the bootstrap fill (`session-bootstrap.ts` moves under it), and buffers frames and prompts that arrive while a Session is Loading or Rewriting, applying them in order after.

3. The lease router (`packages/agent-runtime/src/modules/acp/services/lease-router.ts`) and each lease runtime report harness events to the controller: load or resume answered, harness lost, idle close, lease teardown.
   The per-lease `harnessColdSessions`, `rehydratingSessions` and `bootstrapBySession` become the controller's harness state; orphaned loads stay in the lease, which reports Closed once it recycles the harness.

4. `acp-runtime.ts` `handleAgentLine`: a frame for a Session the controller does not know is logged as a warning and dropped; it never reaches `transcript.append`.

5. A prompt for an Unknown Session starts a load; the prompt waits in the controller and goes to the scheduler when the Session is Ready.

6. Runtime tests: one per row of the README's event table, in `packages/agent-runtime/src/modules/acp/services/acp-runtime/__tests__/session-controller-*.test.ts`, plus the "prompt before catch-up" case.

7. Decided while building it:
   - The bootstrap stays in each lease and reports each fill's start and end to the controller; the controller holds the Session state and the work that waits for Ready.
   - The harness state stays per lease, where each harness process is: open when this lease's harness created, forked, loaded or resumed the Session, cold otherwise.
   - A harness frame during a fill is part of the fill; one for a Session no load brought in is dropped with a log line, and the transcript refuses any line that would start a log outside a load.
   - A steer waits like a prompt, in order behind it.
   - Settings reach the harness only for a Session in memory; a load's answer syncs them before it releases the prompts that waited.
   - The `persist: "none"` mode stays only as a guard for metadata cached with no fill while a file exists, which no path reaches now.

## Acceptance criteria

- [ ] Every event of the table, in every state, does what its cell says; an empty cell's event is logged as a fault.
- [ ] No code path creates a log outside a load.
- [ ] A prompt sent to a Session closed as idle is delivered after the Session is Ready, with its history intact.
- [ ] `mise run //packages/agent-runtime:test` and `mise run check` pass.

## Smoke test

`mise run //packages/agent-runtime:test`.
Then on the cluster: open a Session, wait past the idle close, send a prompt without reopening: its history and the new turn both show.
