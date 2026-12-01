# 08 — The chat's connection indicator

**Depends on:** 07-composer-while-opening
**Part of:** Session loading — see [README](./README.md)

## Context

Every switch between Sessions of a running Agent showed "Connecting to <agent>…" as a full-width strip under the header (`AgentReconnectingNotice`, #6176), which grew the header for what is an ordinary open.
A real drop showed twice: that strip and a "Reconnecting" badge in the header.
Decided with the operator: an ordinary open shows only a small spinner after the agent menu, with its reason in a tooltip, after 400 ms; a real connection problem (a dropped channel, or one that did not open with no load in flight) keeps a visible notice with Retry, as a floating pill over the top of the message column, never in the layout; the header badge goes.
The yellow bar at the bottom ("Reconnecting to server …", `ConnectionBanner`) is the browser's connection to the platform, not the Agent's, and stays as it is.

## Implementation plan

Apply `/react-ui-engineering`.

1. `packages/ui/src/modules/agents/components/agent-connecting-indicator.tsx`: the spinner with a tooltip, shown after 400 ms.
2. `classic-chat-identity.tsx` takes a `status` slot after the agent menu; `chat-view.tsx` passes the indicator while the channel opens during a load of a running Agent's Session.
3. `agent-reconnecting-notice.tsx` becomes a pill; `chat-view.tsx` renders it absolutely at the top of the message column for a channel problem, with Retry, and no longer in the layout's notices slot.
4. The header's "Reconnecting" badge and its `channelLost` prop go.
5. `chat-reconnect.test.ts`: the in-flight open expects no banner (the spinner shows instead); declare it in the pull request's **Gates you changed**.

## Acceptance criteria

- [ ] Switching between Sessions of a running Agent shows no strip; an open longer than 400 ms shows the spinner after the agent menu, with "Connecting to <agent>…" on hover.
- [ ] A dropped channel shows a floating "Reconnecting to <agent>…" pill with Retry over the messages; the header keeps its height and nothing moves.
- [ ] A channel that does not open, with no load in flight, shows the pill with Retry.
- [ ] No "Reconnecting" badge in the header.
- [ ] `mise run //packages/ui:test` and `mise run check` pass.

## Smoke test

In the UI on a local cluster: switch between two cold Sessions of a running Agent and watch the header; then break the Agent's chat socket (Playwright `routeWebSocket`, or stop the agent's relay) and see the pill with Retry float over the messages.
