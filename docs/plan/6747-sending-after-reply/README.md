# A sent message still shows "Sending" after the agent has replied to it

> Working plan — temporary, committed on the feature branch.
> Deleted once the feature ships.

**Issue:** https://github.com/dam-agents/dam/issues/6747

## Goal

A person sends a message to an agent while it works on a turn.
Today the message can keep a "Sending" spinner while the agent's reply to it already shows below it.
The person cannot trust the status, and can send the message again.

After this feature:

- A message that the agent took into its running turn stops saying "Sending" as soon as the runtime reports it, on any agent runtime version.
- A message that waits for the agent to take it stays on the page the whole time: in the queue, then in the conversation.
  It never disappears for the seconds between the two.

## Approach

The page this feature touches is [sessions](../../architecture/sessions.md): the fates of a prompt (accepted, queued, started, steered), the queue every viewer sees, and steering.
Read it before a slice changes that behavior, and update it in the same slice.

**How a message sent mid-turn travels.**
The web chat sends `session/prompt` with a prompt id that it mints (`packages/ui/src/modules/sessions/hooks/use-acp-prompt.ts`).
Until the runtime confirms the message, the chat marks the person's message `unconfirmed: "sending"` and shows "Sending" under it after one second.
The runtime's Prompt Scheduler (`packages/agent-runtime/src/modules/acp/services/acp-runtime/prompt-scheduler.ts`) gives each prompt a fate and tells the sender with `platform/promptAccepted` (with `queued`, or `steered`) and `platform/promptStarted`.
It tells every viewer what waits with `platform/queueChanged`, whose items follow `queuedPromptSchema` in `packages/api-server-api/src/modules/acp/types.ts`.
The chat applies these notices in `packages/ui/src/modules/acp/session-projection.ts`, and the queue panel (`packages/ui/src/modules/sessions/components/queued-prompts.tsx`) shows the runtime's items plus any local send that the runtime has not listed yet.

A harness that steers takes a message into its running turn.
The scheduler steers a message only at a **steer point**: the agent is not writing and has no tool call open.
A steer is a round trip: the runtime sends `_session/steering` to the harness and waits for its answer.
Pi answers only when its run takes the message into the conversation, so the round trip lasts until Pi's current step ends.

A message sent mid-turn takes one of two paths:

- **Straight in.** The message arrives at a steer point with an empty queue.
  The scheduler starts the steer at once.
  It sends no notice until the harness answers, and then sends only `promptAccepted {steered: true}`.
- **Queued, then steered.** The message arrives while a tool call runs.
  The scheduler queues it, lists it in `queueChanged` and sends `promptAccepted {queued: true}` within milliseconds.
  At the next steer point it takes the message out of the queue, announces the shorter queue, and starts the steer.
  When the harness answers, it sends `promptAccepted {steered: true}` and writes the steered echo of the message to the log.

**What goes wrong, reproduced on the local cluster on 2026-12-02.**
The test used a Pi agent (DeepSeek Flash through the IBM proxy) with a task of many one-command tool calls, and a message sent mid-turn.
A recorder in the page logged the runtime's notices in every run.
In runs C and D, a sampler also read the page every 100 ms.

| Run | Path                 | Runtime notices after the send                                      | What the chat showed                                                                                    |
| --- | -------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| A   | straight in          | `steered` at 3.4 s                                                  | "Sending" until the turn ended, 35 s after the steer                                                    |
| D   | straight in          | `steered` at 82 ms                                                  | "Sending" faded in at 1.5 s and stayed until the turn ended at 10.9 s                                   |
| B   | queued, then steered | `queued` at 16 ms; the queue empties at 12.9 s; `steered` at 16.5 s | no "Sending"; from the notices, nothing listed or showed the message for 3.5 s (no sampler in this run) |
| C   | queued, then steered | `queued` at 14 ms; the queue empties at 28 ms; `steered` at 2.05 s  | no "Sending"; the message was on no part of the page for 2.0 s                                          |

Two defects cause this:

1. **"Sending" stays after a straight-in steer** (the issue).
   In `applyUpdateOf`, the `platform_prompt_accepted` case returns `withSteeredSend(...)` when `update.steered` is true and skips `withConfirmedSend(...)`.
   The accepted, queued and started notices all confirm the send; the steered one does not.
   The mark clears only when the turn ends, from `finalizeBubble` in `use-acp-prompt.ts` after the `session/prompt` answer.
   The delivery tracker (`packages/ui/src/modules/sessions/lib/prompt-delivery.ts`) already counts a steered notice as started, and the sessions page already says an acceptance ends "sending", so only the projection is wrong.
2. **The message disappears while its steer is out** (found while testing).
   When the runtime lists a queued message, `withoutQueuedSends` removes the chat's local copy, and the queue panel shows the runtime's row instead.
   When the steer starts, the scheduler's `snapshot()` no longer lists the message, because it left the queue.
   Nothing shows it again until the steered echo arrives.

A third risk comes from the code and was not reproduced: on the straight-in path the sender gets no notice until the harness answers.
This path breaks the sessions page, which makes the acceptance the delivery check and says it normally comes within milliseconds.
The chat's delivery wait is 60 s (`DELIVERY_TIMEOUT_MS`).
A harness that takes a steer only at the end of a long step, as Codex can, makes the chat mark the message "Not delivered".
The late steered notice then restores the message (`recoverDelivery` in `use-acp-prompt.ts`), but until then the person can retry and send it twice.

**Two release trains.**
The UI ships with the api-server.
The agent runtime ships in each agent image, and an agent runs the image it last booted.
So a UI and a runtime of different versions often meet.
Slice 01 fixes the reported defect for every runtime.
Slice 02 needs both sides: a new runtime with an old UI still works, because the UI parses `queueChanged` items without `.strict()` and drops the unknown field; an old runtime with a new UI behaves as after slice 01.

## Sub-issues

| #   | Done | Title                                     | Scope                                                                                                            | Depends on |
| --- | ---- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------- |
| 01  | ✅   | A steered message stops saying "Sending"  | UI: the steered notice confirms the send                                                                         | —          |
| 02  |      | A message being steered stays on the page | Contract, runtime, UI, sessions page: the queue lists a steer in flight; a straight-in steer is accepted at once | 01         |

## Decisions

D1 and D5 are Petr's choices on 2026-12-02: D1 after the reproduction, D5 after the plan review.
D2 to D4 are this plan's proposals; change them before the implementation starts if they are wrong.
D6 follows Petr's standing rule on tests.

- **D1 — Both defects in one PR.** The vanishing message is folded in as slice 02, because it causes the same distrust as the issue: the person cannot see that their message is on its way.
- **D2 — The UI fix comes first and stands alone.** It is the whole fix of the reported defect on any runtime, so it must not depend on slice 02.
- **D3 — A straight-in steer is accepted at once, as queued.** The runtime has the message at that moment, as it has a queued one.
  The sender gets `promptAccepted {queued: true}` when the steer starts, and `promptAccepted {steered: true}` when the harness takes it, as on the queued path.
  The runtime then matches the sessions page again: every acceptance comes within milliseconds, a steered one included.
  This also ends the risk of a false "Not delivered" during a long steer round trip.
- **D4 — The queue lists a steer in flight.** Its prompts stay in the `queueChanged` items, marked `steering: true` and not editable, until the steer settles.
  The scheduler's own checks keep counting its queue alone; only what viewers get changes.
- **D5 — A steering row says "Up next".** The row keeps the message, its sender and the clock icon, says "Up next" in place of "Queued" ("Up next · Alice" for another person's message), and has no Send now, Edit or Remove.
  "Up next" says that the agent reads the message next, and that nobody can change it any more.
  It is true for every wait: a steer can take 82 ms, or minutes on Pi and Codex when it starts during a command (after the one-minute steer wait, or after Send now), because the command runs to its end first.
  The label shows at once, with no spinner and no fade-in.
  Alternative not taken: a spinner and "Sending".
  A spinner that says "Sending" for minutes looks like a network fault, so the person can send the message again, which is the distrust this issue is about.
  It would also give "sending" a second meaning; the chat and the sessions page keep it for a message the runtime does not have yet.
  The indicator keeps the queue row's reveal: always shown on a narrow screen, and only on hover or focus on a wide one.
  So on a desktop a steering row looks like a queued row until the person points at it; the message stays on the page, which is the goal of slice 02.
  No Figma frame shows this row: on 2026-12-02 neither the DAM-DEV file nor the DAM JAM file had a queued message, a "Sending" line or a steering state.
  The nearest frame, "Chat: agent is working" on the DAM-DEV #6702 page, shows only the composer's "Queue a message…" placeholder.
  So D5 builds the state only from parts the chat already has, and a designer can still change it.
- **D6 — No new tests.** Verification is the existing suites, the gates that slice 02 changes, and the manual smoke test on a steering harness.
  The e2e mock harness does not steer, so the e2e suite does not reach either path.

## Conventions & glossary

- **Straight-in steer** — a message steered as it arrives, at a steer point with an empty queue; `submit` calls `beginSteer([submission])`.
- **Queued, then steered** — a message queued first and steered from the queue at the next steer point (`steerFromQueue`).
- **Steer in flight** — the batch held in the scheduler's `steering` map (lead entry) and `steeringBatches` (its members) between `beginSteer` and `settleSteer`.
- **Unconfirmed** — `Message.unconfirmed` (`"sending" | "waking"`) in `packages/ui/src/types.ts`; the person's message shows it until the runtime accepts or starts the prompt.
- Apply `/react-ui-engineering` to every change in `packages/ui`, and `/typescript-engineering` to the runtime and the contract package.
- Follow [the comment guidelines](../../guidelines/comment-guidelines.md) and run `mise run check:comment-types` after a code change.
- Run `mise run //packages/ui:fix` after a UI edit.

## Whole-feature smoke test

On the local cluster ([`cluster-ops`](../../../.agents/skills/cluster-ops/SKILL.md)):

1. Build the branch: `mise run cluster:build -- api-server agents`, then restart the test agent so its machine boots the new image.
2. Sign in at `http://localhost:4444` and open an agent whose harness steers (Pi, Claude Code or Codex) and that has a working model Connection.
3. In the page console, record the runtime's notices: wrap `window.WebSocket` so that each new socket pushes every incoming text frame that contains `promptAccepted`, `queueChanged` or `stopReason` into an array with `Date.now()`.
   Install it before you open the session; a socket opened earlier is not recorded.
4. Straight in: send "Run `echo t1` up to `echo t15`, each as its own tool call, one at a time.
   Before each call, write one short sentence saying which one comes next."
   After a few steps, send a short message.
   The message went straight in when the first `queueChanged` that lists it already marks it `steering: true`.
   When that first listing has no `steering`, it was queued first: send another message until one goes straight in.
   Expect: `promptAccepted {queued: true}` and a `queueChanged` that lists the message with `steering: true`, then `promptAccepted {steered: true}`, then a `queueChanged` without it.
   The message shows in the queue as "Up next" while the harness has not read it, then in the conversation with no "Sending" under it, and the agent's reply continues below it.
   A fast steer shows "Up next" for too short a time to see; the notices still prove the order.
   On a wide screen, the queue row shows its status only while the pointer is on it, here and in step 5.
5. Queued, then steered: send "Run `sleep 25; echo long` as one tool call, then `sleep 2; echo short`, then reply with both outputs."
   During the `sleep 25`, send a short message.
   Expect: the queue row says "Queued" with its controls; when the command ends, the row says "Up next" with no controls; then the message moves into the conversation.
   Sample the page every 100 ms: the message text is on the page at every sample from the send to the end of the turn.
   Run it once more, and during the `sleep 25` click Edit on the queued row and leave the editor open.
   Expect: when the command ends, the editor closes and the toast says "Already sent — it can no longer be changed."
6. With the agent idle, send a message: no queue row, no "Sending" after the first second, the reply streams as before.

## Delivery

Each sub-issue is one atomic commit.
The whole feature lands as a single PR for https://github.com/dam-agents/dam/issues/6747.
The PR carries screenshots or a recording of the running app for both paths, as the web UI proof rule asks.
