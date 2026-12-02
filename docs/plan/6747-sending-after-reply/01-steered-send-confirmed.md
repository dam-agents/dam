# 01 — A steered message stops saying "Sending"

**Part of:** A sent message still shows "Sending" after the agent has replied to it — see [README](./README.md)

## Context

When the runtime steers a message straight into a running turn, the only notice the sender gets is `platform/promptAccepted {steered: true}`.
The chat's projection handles that notice in `withSteeredSend` and never clears the person's `unconfirmed` mark, so "Sending" stays until the turn ends.
This slice makes the steered notice confirm the send, as the accepted, queued and started notices already do.
It is the whole fix of the reported defect, and it works with every agent runtime version (D2).

## Implementation plan

Apply `/react-ui-engineering`.

1. In `packages/ui/src/modules/acp/session-projection.ts`, `applyUpdateOf`, case `"platform_prompt_accepted"`: confirm the send before the `steered` branch.
   Compute `withConfirmedSend(messages, update.promptId)` first, and pass that result to `withSteeredSend` when `update.steered` is true; the `queued` branches keep using it as today.
   `withConfirmedSend` drops `unconfirmed` from the person's message (its id is the prompt id) and from the reply placeholder; `withSteeredSend` then removes the placeholder and continues the turn below the message, as today.
2. Read the descriptions of `withConfirmedSend` and `withSteeredSend` again.
   `withConfirmedSend` already says that `platform/promptAccepted` confirms a send, so expect no change; change a description only if it no longer reads true, per [the comment guidelines](../../guidelines/comment-guidelines.md).
3. Leave `docs/architecture/sessions.md` as it is: it already says the acceptance ends "sending", and a steer is a fate of acceptance.
4. Run `mise run //packages/ui:fix` and `mise run check:comment-types`.

## Acceptance criteria

- [ ] After `platform/promptAccepted {steered: true}` for a send with `unconfirmed: "sending"` or `"waking"`, the person's message has no `unconfirmed`, is marked `steered`, and a reply of the running turn opens below it.
- [ ] The accepted, queued and started notices, and a notice for another prompt id, change the messages as before.
- [ ] The delivery tracker (`prompt-delivery.ts`) and `use-acp-prompt.ts` are unchanged.
- [ ] `mise run //packages/ui:test` and `mise run check` pass.

## Smoke test

1. Run `mise run //packages/ui:test`; `unconfirmed-send.test.ts`, `send-queued-first.test.ts` and `steered-placement.test.ts` pass unchanged.
2. On the local cluster ([`cluster-ops`](../../../.agents/skills/cluster-ops/SKILL.md)), run `mise run cluster:build -- api-server`, then hard-reload `http://localhost:4444` so the new bundle loads.
3. Open an agent whose harness steers (Pi, Claude Code or Codex), install the notice recorder from the README's whole-feature smoke test, and give the "`echo t1` up to `echo t15`" task.
4. After a few steps, send a short message, until the recorder shows one whose only notice before the reply is `promptAccepted {queued: false, steered: true}` (straight in; the runtime of this slice does not list it yet).
5. Expect: once that notice arrives, `document.querySelector('[data-testid="send-unconfirmed"]')` is `null`, and the agent's reply continues below the message.
   Before this slice the element stays until the turn ends.

The implementing agent runs these steps, then prints a short manual guide so the user can repeat steps 3 to 5 by hand.
