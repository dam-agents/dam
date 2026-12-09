# 07 — Cold-open check

**Depends on:** 04-catch-up-by-address-runtime
**Part of:** Session Controller — see [README](./README.md)

## Context

With one writer, a Replay Log falls behind only after a hard crash, a write outside the controller, or an unknown bug.
This slice checks a cold open with the turn rule and the cheap check, and repairs what it finds.

## Implementation plan

Apply `/typescript-engineering`.

1. The controller's load from the file: if the log ends in a turn-started line with no turn-ended line, the Session is suspect.

2. A suspect Session, or any Session whose image reads the harness's history: run the cheap check (`replay-history.ts` `missingFrom`, the Claude Code lib's `{ sessionId, after }`), and append what is missing.

3. A suspect Session with no reader: rebuild once through the harness's `session/load`, under a new epoch.

4. The check runs before the interrupted-turn recovery resumes a cut-off turn (`interrupted-turn-recovery.ts`).

5. Log every repair and rebuild with the Session and the count.

6. Runtime tests: a log ending mid-turn with a reader, without a reader, and a log ending after a turn.

7. Decided while building it:
   - The check runs before the interrupted-turn recovery by construction: the recovery resumes a Session through the runtime, and since 02 nothing reaches the harness for a Session not in memory before its fill, which is where the check runs.
   - A rebuild starts the file over, so the fill reads the prompts the old file left waiting first and the runtime queues them again with their records written to the new log.
   - A log that ends mid-turn and is repaired from a reader keeps no end line for that turn, so its next cold open runs the cheap check again, which costs a stat when nothing changed.
   - The rule reads the turn lines in the part of the file a fill reads; a turn that started before that part and never ended is not seen.

## Acceptance criteria

- [ ] A log cut off mid-turn is repaired on its next cold open; one that ends after a turn is not checked beyond the cheap check.
- [ ] A Session idle at a crash is never rebuilt.
- [ ] Each repair is in the runtime log.
- [ ] `mise run //packages/agent-runtime:test` and `mise run check` pass.

## Smoke test

`mise run //packages/agent-runtime:test`.
On the cluster: start a long turn, kill the agent's machine, reopen the Session: the reply is complete and the runtime log names the repair.
