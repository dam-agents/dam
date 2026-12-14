import { describe, expect, it } from "vitest";

import {
  transition,
  type SessionEffect,
  type SessionEvent,
  type SessionState,
} from "../session-states.js";

/**
 * TEST_OVERVIEW: the Session Controller's event table. Each row is one event
 * and says, for every Session state, the next state and what the controller
 * does; a state the event cannot meet is a fault. The rows are the README's
 * event table of the Session Controller plan, so a change to what a state
 * does with an event shows here first.
 */

const STATES: readonly SessionState[] = [
  "unknown",
  "loading",
  "ready",
  "rewriting",
  "deleted",
];

type Expected = readonly [SessionState, ...SessionEffect[]] | "fault";

const ROWS: readonly [SessionEvent, Record<SessionState, Expected>, string][] =
  [
    [
      "load",
      {
        unknown: ["loading", "startLoad", "answerWhenReady"],
        loading: ["loading", "answerWhenReady"],
        ready: ["ready", "answerByAddress"],
        rewriting: ["rewriting", "answerNewEpoch"],
        deleted: ["deleted", "refuse"],
      },
      "a load starts a fill only for a Session not in memory, and waits for one already running",
    ],
    [
      "page",
      {
        unknown: ["unknown", "readFile"],
        loading: ["loading", "wait"],
        ready: ["ready", "readMemoryThenFile"],
        rewriting: ["rewriting", "wait"],
        deleted: ["deleted", "refuse"],
      },
      "a page before an address reads memory first, and the file for a Session not in memory",
    ],
    [
      "prompt",
      {
        unknown: ["loading", "startLoad", "holdUntilReady"],
        loading: ["loading", "holdUntilReady"],
        ready: ["ready", "logQueued", "openHarnessIfClosed"],
        rewriting: ["rewriting", "holdUntilReady"],
        deleted: ["deleted", "refuse"],
      },
      "a prompt for a Session not in memory starts its load and waits, so it always follows its history",
    ],
    [
      "harnessFrame",
      {
        unknown: ["unknown", "warnAndDrop"],
        loading: ["loading", "holdUntilFilled"],
        ready: ["ready", "logInOrder"],
        rewriting: ["rewriting", "holdUntilFilled"],
        deleted: ["deleted", "drop"],
      },
      "a harness frame never brings a Session into memory",
    ],
    [
      "harnessAnswered",
      {
        unknown: "fault",
        loading: "fault",
        ready: ["ready", "harnessOpen", "runQueue"],
        rewriting: ["rewriting", "harnessOpen"],
        deleted: "fault",
      },
      "a harness load or resume answer opens the harness of a Session in memory",
    ],
    [
      "turnLine",
      {
        unknown: "fault",
        loading: "fault",
        ready: ["ready", "logTurnLine"],
        rewriting: "fault",
        deleted: "fault",
      },
      "turn lines are logged only for a Session in memory",
    ],
    [
      "lastWatcherLeft",
      {
        unknown: "fault",
        loading: "fault",
        ready: ["ready"],
        rewriting: "fault",
        deleted: "fault",
      },
      "the last watcher leaving changes nothing; the transcript stays",
    ],
    [
      "harnessIdle",
      {
        unknown: "fault",
        loading: "fault",
        ready: ["ready", "closeHarness", "harnessClosed"],
        rewriting: "fault",
        deleted: "fault",
      },
      "an idle harness closes the harness only, and the Session stays Ready",
    ],
    [
      "budgetFull",
      {
        unknown: "fault",
        loading: "fault",
        ready: ["unknown", "evict"],
        rewriting: "fault",
        deleted: "fault",
      },
      "a full memory budget evicts a Ready Session, which becomes Unknown",
    ],
    [
      "modelChange",
      {
        unknown: ["unknown", "updateMetadata"],
        loading: ["loading", "updateMetadata"],
        ready: ["ready", "changePipe", "harnessClosed", "blockedWhileTurnRuns"],
        rewriting: ["rewriting", "wait"],
        deleted: ["deleted", "refuse"],
      },
      "a model change moves only the pipe of a Session in memory",
    ],
    [
      "rewrite",
      {
        unknown: ["unknown", "loadFirst"],
        loading: ["loading", "wait"],
        ready: ["rewriting"],
        rewriting: "fault",
        deleted: ["deleted", "refuse"],
      },
      "a rewind, reset or fork rewrites only a Session in memory",
    ],
    [
      "delete",
      {
        unknown: ["deleted", "retire"],
        loading: ["deleted", "retire"],
        ready: ["deleted", "closeHarness", "retire"],
        rewriting: ["deleted", "retire"],
        deleted: "fault",
      },
      "a delete retires the Session from every state",
    ],
    [
      "leaseTornDown",
      {
        unknown: "fault",
        loading: "fault",
        ready: ["ready", "harnessClosed"],
        rewriting: ["rewriting", "harnessClosed"],
        deleted: "fault",
      },
      "a lease tearing down closes its harness and nothing else",
    ],
  ];

describe("the Session Controller's event table", () => {
  // TEST_SCENARIO: one row of the event table per case, every state checked: the next state and the effects, or a fault where the state cannot meet the event.
  it.each(ROWS)("%s: %s", (event, cells) => {
    for (const state of STATES) {
      const expected = cells[state];
      const result = transition(state, event);
      if (expected === "fault") {
        expect(result, `${event} in ${state}`).toHaveProperty("fault");
        continue;
      }
      const [next, ...effects] = expected;
      expect(result, `${event} in ${state}`).toEqual({ next, effects });
    }
  });

  // TEST_SCENARIO: a fill ending brings a Loading or Rewriting Session to Ready and applies what waited; a failed fill leaves it Unknown.
  it("ends a fill in Ready, or Unknown when it failed", () => {
    expect(transition("loading", "filled")).toEqual({
      next: "ready",
      effects: ["applyHeld"],
    });
    expect(transition("loading", "fillFailed")).toEqual({
      next: "unknown",
      effects: ["drop"],
    });
    expect(transition("rewriting", "rewritten")).toEqual({
      next: "ready",
      effects: ["applyHeld"],
    });
  });
});
