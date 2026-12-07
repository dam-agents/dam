# 04 — Pins keep the user's order inside each agent

**Part of:** the left nav tree — see [README](./README.md)

## Context

Pins exist today: for each user, on the server, at most 200, listed by newest activity.
In the tree, pinned rows sit under their agent in an order the user sets, and a new pin lands at the bottom.
This slice gives each pin a position and adds the call that saves a new order.
Today's Pinned section must keep its order, so the list call does not change how it sorts.

## Implementation plan

Apply the `/typescript-engineering` skill.
The agents' manual order is the model: `packages/api-server/src/modules/sidebar-order/` and `packages/api-server-api/src/modules/sidebar-order/`.
There the UI computes the new order and the server replaces the stored one.

### Table

1. In `packages/db/src/schema.ts`, add `position` to `sessionPins`: integer, nullable.
   Nullable on purpose: the pins that exist today get no value, and no hand-written backfill is needed.
2. Generate the migration: `mise run //packages/db:generate -- --name session_pin_position`, and add the comment at the top of the `.sql` that says why.

### The order rule

The order of one user's pins inside one agent is: **position ascending with nulls first, then pinned time ascending**.

- Pins from before this change all have a null position, so they order by pinned time, oldest first.
- A new pin gets `max(position) + 1` over the user's pins of the same agent, or 0 when none has a position.
  It sorts after every null and after every stored position, so it lands at the bottom.
- `setOrder` writes positions `0..n-1` for the Sessions it names.

Put this rule in the session-pins domain layer as a pure function that ranks one agent's pins.

### Contract

3. `packages/api-server-api/src/modules/session-pins/types.ts`: add `position` to `SessionPin` and `setOrder` to `SessionPinsService`, as the README pins them.
   Update the doc comment of `SessionPin`.
4. `packages/api-server-api/src/modules/session-pins/schemas.ts`: an input schema for `setOrder`: an `agentId` and a list of `sessionId`s, at most `SESSION_PINS_MAX`, with no repeats.
5. `packages/api-server-api/src/modules/session-pins/router.ts`: add `setOrder` with the same procedure as `pin`.

### Server

6. `packages/api-server/src/modules/session-pins/infrastructure/session-pins-repository.ts`:
   - `listForOwner` also returns `position`;
   - `insert` takes the position to store;
   - a new method that sets the positions of one owner's pins of one agent, in one transaction.
7. `packages/api-server/src/modules/session-pins/services/session-pins-service.ts`:
   - `list`: give each pin its `position`, the rank from the order rule, counted from 0 inside its agent.
     Keep the sort of the returned list as it is today.
   - `pin`: store the new pin at the bottom, as the rule says.
   - `setOrder`: check `mayPin` for the agent, like `pin`.
     Ignore a named Session the user has not pinned.
     Pins of that agent the input does not name keep their relative order and go after the named ones.

### What must not change

- `unpin`, the cap, and who may pin.
- The three callers outside the module: retention's kept sessions, the agent cleanup hook and the watcher's `onSessionsGone`, all wired in `packages/api-server/src/bootstrap.ts`.
- The order `sessionPins.list` returns, which today's Pinned section shows.

## Acceptance criteria

- [ ] `mise run //packages/db:check` passes with the new migration.
- [ ] Every pin in `sessionPins.list` has a `position`, and inside one agent the positions are `0..n-1` with no gap.
- [ ] Pins made before this change are ranked by pinned time, oldest first.
- [ ] A new pin gets the highest position in its agent.
- [ ] After `setOrder`, `list` returns the positions that were set, and they survive a restart of the api-server.
- [ ] `setOrder` for one agent does not change the positions in another agent.
- [ ] `setOrder` on an agent the user may not pin on is refused.
- [ ] With the tree off, today's Pinned section shows the same order as before.

## Smoke test

```sh
mise run //packages/db:check
mise run //packages/api-server-api:check
mise run //packages/api-server:check
mise run //packages/api-server:test
mise run check:comment-types
```

The module has no tests today, and the order rule is a pure function with edges (nulls, a new pin after a reorder).
This is the exception to "no new tests": add one unit test for the ranking function under `packages/api-server/src/__tests__/unit/`.

Then, on the local cluster, after `mise run cluster:build api-server`:

1. Pin three sessions of one agent in today's nav.
2. Call `sessionPins.list` from the network tab: positions are 0, 1, 2 in the order you pinned.
3. Call `sessionPins.setOrder` with the three ids reversed, then `list` again: the positions are reversed.
4. Pin a fourth session: it has position 3.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
