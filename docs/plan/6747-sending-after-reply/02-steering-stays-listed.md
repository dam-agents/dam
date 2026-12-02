# 02 — A message being steered stays on the page

**Depends on:** 01-steered-send-confirmed
**Part of:** A sent message still shows "Sending" after the agent has replied to it — see [README](./README.md)

## Context

A queued message disappears from the page while its steer is out: the scheduler stops listing it when the steer starts, the chat already gave its local copy away to the queue row, and nothing shows it until the steered echo arrives (2.0 s measured on the page in one run, about 3.5 s from the notices of another).
A straight-in steer has a second gap: its sender gets no notice until the harness takes the message, so a steer round trip longer than the chat's 60 s delivery wait can end in a false "Not delivered" (from the code; not reproduced).
The late steered notice restores the message, but the person can send it again before that.
This slice keeps a steer in flight in the queue every viewer sees, marked `steering`, and accepts a straight-in steer at once as queued (D3, D4).
The queue row of such a message says "Up next" and has no controls (D5).

## Implementation plan

Apply `/typescript-engineering` to the contract and the runtime, and `/react-ui-engineering` to the UI.

**Contract.**

1. In `packages/api-server-api/src/modules/acp/types.ts`, add an optional boolean `steering` to `queuedPromptSchema`, beside `starting`: the prompt is part of a steer in flight.
   Keep it optional, so a runtime and a UI of different versions still parse each other's items.

**Runtime** (`packages/agent-runtime/src/modules/acp/services/acp-runtime/`).

2. In `prompt-scheduler.ts`, give viewers a listing that puts the members of the steer in flight first, then the queue as `snapshot()` lists it today.
   The members are `steeringBatches.get(lead) ?? [lead]` for the lead in `steering.get(sessionId)`, not the lead itself, which can be a merged frame.
   Each member is listed as `snapshot()` lists a queued entry, with `steering: true` and `editable: false`.
   The scheduler's own checks keep counting the queue alone: `hasWork`, `anyWork`, and the turn-end `nextPromptWaiting` in `acp-runtime.ts` (`promptScheduler.snapshot(sid).length > 0`) keep their meaning.
   Use the new listing in `announceQueue` and in `queueOf` (the queue a session load returns, `session-bootstrap.ts`) in `acp-runtime.ts`.
3. Announce the queue on every change of the steer in flight, after the change:
   - when a steer starts: announce inside `beginSteer`, after it sets `steering` and before it calls `deps.steer`, and drop the announcement in `steerFromQueue`, so each start announces once.
     Today `steerFromQueue` announces before `beginSteer` sets `steering`, so that announcement would miss the batch.
     Announce before `deps.steer`, because an interrupt-and-continue steer can settle inside that call: when the runtime cannot send the cancel, `finish` calls `resolveSteer` at once, and the refusal's announcements must come after the steering one.
     This also covers `submitSteerOnly` and `submit`, which call `beginSteer` directly, so a channel's steer-only entry is listed while its steer is out, as it is while it waits in the queue.
   - when a steer is injected: in `settleSteer`, after every member has joined the turn (`joinTurn`, which sends the steered notice and writes the steered echo through `onSteered`), so the row leaves the list after the echo reached every viewer.
     The echo fan-out (`session-transcript.ts`, `appendEcho` → `fanOut`) and `announceQueue` both send synchronously, so the echo always arrives first.
   - when a steer is refused: `settleSteer` deletes `steering` before `enqueue` puts each ordinary member back at the head, so those announcements list them as plain queued prompts.
     A batch of steer-only entries alone has no ordinary member, so nothing announces it and its steering row stays listed until the next change of the queue.
     Announce once at the end of the refused branch, so every refusal announces.
   - when the queue is dropped: `dropQueue` already deletes `steering` before it announces.
4. In `submit`, on the straight-in path (`!queues.get(sessionId)?.length && canSteerNow(submission)`), set `submission.queuedAt` to now and send `notifyAccepted(submission, true)` before `beginSteer`, as the queued path accepts after `enqueue`.
   The queued acceptance must reach the sender before the steered one: a steered notice followed by a queued one makes the chat mark the message queued again and hide it.
   Setting `queuedAt` is required, not cosmetic: `onSteered` in `acp-runtime.ts` passes the sender's channel as the echo's originator only when `queuedAt` is unset, and `appendEcho` skips the originator.
   Once the chat sees the prompt listed it drops its local copy, so the sender needs the echo like every other viewer.
   Leave `submitSteerOnly` without an acceptance: a steer-only entry answers its sender in its own way.
   Other senders of a steerable prompt now get the two notices and their own steered echo too, and none of them reacts.
   Slack's message-surface prompts go through the api-server's ACP client, whose `toPromptUpdate` (`packages/api-server/src/core/acp-client.ts`) drops `user_message_chunk` and which reads no `promptAccepted`.
   The trigger driver mints no prompt id, so it gets no acceptance, and CLI prompts are not steerable.
5. Check the interrupt-and-continue path (`interrupt-steers.ts`): it settles through `resolveSteer` → `settleSteer`, so the listing covers the window between the cancel and the harness taking the new prompt.
6. Update the existing runtime tests that pin the old notices of a straight-in steer or the old queue lists, and list each one in the PR's "Gates you changed".
   Expect, under `packages/agent-runtime/src/`, `__tests__/unit/prompt-scheduler-steer-wait.test.ts`, and in `modules/acp/services/acp-runtime/__tests__/` `acp-runtime-steer-points.test.ts`, `acp-runtime-steer-not-taken.test.ts` and `acp-runtime-senders.test.ts`; add no new tests (D6).

**UI** (`packages/ui`).

7. In `src/modules/sessions/components/queued-prompts.tsx`, `QueuedPromptItem`: when `item?.steering === true`, the indicator keeps the `Time` icon and says "Up next" in place of "Queued", and keeps the "· sender" suffix ("Up next · Alice") (D5).
   It shows the label at once, with no spinner and no fade-in.
   Keep `data-testid="prompt-queued-indicator"` on the indicator, and keep the indicator's hover reveal on wide screens as it is.
   Rename the component's local `steering` (the session's `sessionSteering`, which picks the Send now tooltip) to `sessionSteering`, so it does not read as the item's new `steering`.
   `target` is already `null` for an item that is not editable, so the row shows no Send now, Edit or Remove.
   An editor that is open on the row when its steer starts cannot save any more: `save` returns at once when `target` is `null`, so Save does nothing.
   Today the row goes away at that moment, and the editor goes with it.
   So when the item becomes `steering` while the editor is open, close the editor and show the `ALREADY_SENT` toast once ("Already sent — it can no longer be changed."), as a refused edit already does.
   `QueuedPrompts` already lists every item that is not `starting`, so a steering item is shown with no change there.
8. Check, and change only if needed, the code that reads the queue items:
   - `withoutQueuedSends` in `src/modules/acp/session-projection.ts`: a steering item is not `starting`, so it counts as queued and the chat's local copy gives way to the row, as for a queued item.
     Its description ("The sender's own bubbles for a prompt the runtime queued give way to the queue …") sits above `isQueuedSend`, beside that function's own description; move it back above `withoutQueuedSends`.
   - `sendWaits` and `conversationEmpty` (`session-projection.ts`), `queueClear` in `src/modules/sessions/hooks/use-take-back.ts`, `queueWaiting` in `src/modules/sessions/hooks/use-acp-session.ts`: each counts a steering item as waiting work, which is right.
9. Run `mise run //packages/ui:fix` and `mise run check:comment-types`.

**Docs.**

10. In `docs/architecture/sessions.md`, following [the documentation guidelines](../../guidelines/documentation-guidelines.md) with one sentence per line (`mise run fix:markdown`):
    - in the fates paragraph, "every viewer sees each change and can edit or remove a prompt until it starts" becomes "until it starts or its steer begins";
    - in the steering section, after "A refused steer queues again at the head, …", say that while a steer is out its prompts stay in the queue every viewer sees, marked steering, which nobody can change, until the harness takes them or refuses them, and that the chat shows them as **up next**; and that a prompt steered the moment it arrives is accepted at once as queued, as one that waits for a steer point is, so its sender never waits on the harness for an acceptance;
    - leave the delivery section's **sending** as it is: it still means a message the runtime does not have yet;
    - bump `Last verified`.

    Done as (2026-12-02): main rewrote `sessions.md` to the architecture style guide before this slice, and the page had 16 words left under its 1,500-word cap.
    So the slice adds one sentence to the steering paragraph: "A steer keeps its prompts in the queue as **steering**, and nobody can change them."
    The fates sentence and the delivery section stay as they are: the delivery section already says that every prompt is accepted within a short wait, and this slice makes the straight-in steer keep that promise.

**Left as is.**
On an interrupt-and-continue harness (Bob, Copilot), the runtime records a steer's prompts as undelivered from the cancel until the harness takes them.
A session load in that window already shows them as "Not delivered"; after this slice the load also lists them as steering, so the message shows twice until the steer settles.
The window is short and the "Not delivered" half is older than this feature, so this slice does not change it.

## Acceptance criteria

- [x] From the start of a steer until it settles, every `platform/queueChanged` lists its prompts with `steering: true` and `editable: false`, ahead of the queue.
- [x] An injected steer leaves the list in the first `queueChanged` after its steered echo; a refused steer comes back as plain queued prompts at the head.
- [x] Every refused steer announces the queue, a batch of steer-only entries alone included, so no steering row stays listed after its steer settles.
- [x] A straight-in steer sends its sender `promptAccepted {queued: true}` when the steer starts and `promptAccepted {steered: true}` when the harness takes it, and every viewer, its sender included, gets its steered echo.
- [x] `platform/updateQueued`, `platform/removeQueued` and `platform/steerQueued` still refuse a prompt whose steer is out, as "no longer queued".
- [x] A session load during a steer returns the steering prompts in its queue.
- [x] `hasWork`, `anyWork` and the turn-end `nextPromptWaiting` behave as before.
- [x] The queue row of a steering prompt shows the clock and "Up next" (with "· sender" for another person's message), with no Send now, Edit or Remove; a queued row is unchanged.
- [x] An editor open on a queued row closes with the "Already sent" toast when the row's steer starts.
- [x] `docs/architecture/sessions.md` says the above, with a new `Last verified` date.
- [x] `mise run //packages/agent-runtime:test`, `mise run //packages/ui:test` and `mise run check` pass.

## Smoke test

1. Run `mise run //packages/agent-runtime:test` and `mise run //packages/ui:test`.
2. Run the README's whole-feature smoke test, steps 1 to 6.
   Step 4 proves the straight-in path, step 5 the queued-then-steered path, step 6 that an idle send is unchanged.

The implementing agent runs these steps, then prints a short manual guide so the user can repeat steps 4 and 5 of the whole-feature smoke test by hand.
