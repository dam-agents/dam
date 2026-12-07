# 08 — Reorder pinned rows

**Depends on:** 04-pin-order, 05-tree-behind-internal-feature
**Part of:** the left nav tree — see [README](./README.md)

## Context

Pinned rows show in the order of their positions since slice 05, and slice 04 added the call that saves a new order.
This slice lets the user set that order in the tree, by drag and from the keyboard, inside one agent.

## Implementation plan

Apply the `/react-ui-engineering` skill.
The agents' manual order is the model, and it uses no library: native HTML drag and drop in `useOrderDrag` (`packages/ui/src/modules/agents/hooks/use-order-drag.ts`), pure order functions in `packages/ui/src/modules/agents/lib/sidebar-order.ts`, and actions in `packages/ui/src/modules/agents/hooks/use-sidebar-order-actions.ts`.

1. **Mutation**: add a `setOrder` mutation beside the pin actions in `packages/ui/src/modules/sessions/api/session-pins.ts`.
   Update the cached pin list optimistically, so the row lands where it was dropped without a flicker, and roll back on an error.
2. **Order functions**: `orderAfterMove` and `orderAfterStep` already compute a list after a move or a step.
   Reuse them for session ids when they fit as they are.
   If they carry agent-only rules, such as the cap or the merge of unstored ids, add two small functions for pins in the nav-tree module's `lib/`; do not bend the agents' functions.
3. **Drag**: make pinned rows draggable with `useOrderDrag`.
   The hook keeps a `scope` in its store; give each agent's pinned rows their own scope, so a row cannot drop into another agent, and a pinned row and an agent header cannot drop on each other.
   Show the drop line before or after the target row, as the agent rows do.
4. **Keyboard**: Alt+ArrowUp and Alt+ArrowDown on a focused pinned row step it by one, through the hook's `onStep`.
5. **Only pinned rows** are draggable.
   Recent rows and the "N more" line are neither draggable nor drop targets.
6. A row keeps a fixed height while it is dragged, and the other rows do not jump until the drop.

## Acceptance criteria

- [ ] Dragging a pinned row above or below another pinned row of the same agent changes the order, and the order holds after a reload and in another browser.
- [ ] A pinned row cannot be dropped into another agent, onto a recent row, or onto an agent header.
- [ ] Dragging an agent header still reorders agents, and cannot drop on a session row.
- [ ] Alt+ArrowUp and Alt+ArrowDown move the focused pinned row by one place; at the first or last place they do nothing.
- [ ] A failed save puts the row back and tells the user.
- [ ] With the tree off, today's Pinned section still lists pins by newest activity.

## Smoke test

```sh
mise run //packages/ui:check
mise run //packages/ui:test
mise run check:comment-types
```

`packages/ui/src/__tests__/unit/sidebar-order.test.ts` covers the agents' order functions and must stay green.

Then, on the local cluster, after `mise run cluster:build ui` and a hard reload of the tab, with the tree on:

1. Pin three sessions in one agent and two in another.
2. Drag the third row of the first agent to the top; reload; the order holds.
3. Try to drop it into the other agent: no drop line shows there.
4. Focus a pinned row and press Alt+ArrowDown: it moves one place down.
5. Open the app in a second browser as the same user: the order is the same.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
