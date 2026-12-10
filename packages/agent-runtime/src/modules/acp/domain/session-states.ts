export type SessionState =
  "unknown" | "loading" | "ready" | "rewriting" | "deleted";

export type HarnessState = "closed" | "opening" | "open";

export type SessionEvent =
  | "load"
  | "page"
  | "prompt"
  | "harnessFrame"
  | "harnessAnswered"
  | "filled"
  | "fillFailed"
  | "turnLine"
  | "lastWatcherLeft"
  | "harnessIdle"
  | "budgetFull"
  | "modelChange"
  | "rewrite"
  | "rewritten"
  | "delete"
  | "leaseTornDown";

export type SessionEffect =
  | "startLoad"
  | "answerWhenReady"
  | "answerByAddress"
  | "answerNewEpoch"
  | "readFile"
  | "readMemoryThenFile"
  | "wait"
  | "logQueued"
  | "holdUntilReady"
  | "openHarnessIfClosed"
  | "warnAndDrop"
  | "logInOrder"
  | "holdUntilFilled"
  | "applyHeld"
  | "harnessOpen"
  | "runQueue"
  | "logTurnLine"
  | "closeHarness"
  | "evict"
  | "updateMetadata"
  | "changePipe"
  | "blockedWhileTurnRuns"
  | "harnessClosed"
  | "loadFirst"
  | "refuse"
  | "drop"
  | "retire";

export type Transition =
  { next: SessionState; effects: readonly SessionEffect[] } | { fault: string };

type Cell = readonly [SessionState | null, ...SessionEffect[]];
type Row = Partial<Record<SessionState, Cell>>;

const TABLE: Record<SessionEvent, Row> = {
  load: {
    unknown: ["loading", "startLoad", "answerWhenReady"],
    loading: [null, "answerWhenReady"],
    ready: [null, "answerByAddress"],
    rewriting: [null, "answerNewEpoch"],
    deleted: [null, "refuse"],
  },
  page: {
    unknown: [null, "readFile"],
    loading: [null, "wait"],
    ready: [null, "readMemoryThenFile"],
    rewriting: [null, "wait"],
    deleted: [null, "refuse"],
  },
  prompt: {
    unknown: ["loading", "startLoad", "holdUntilReady"],
    loading: [null, "holdUntilReady"],
    ready: [null, "logQueued", "openHarnessIfClosed"],
    rewriting: [null, "holdUntilReady"],
    deleted: [null, "refuse"],
  },
  harnessFrame: {
    unknown: [null, "warnAndDrop"],
    loading: [null, "holdUntilFilled"],
    ready: [null, "logInOrder"],
    rewriting: [null, "holdUntilFilled"],
    deleted: [null, "drop"],
  },
  harnessAnswered: {
    ready: [null, "harnessOpen", "runQueue"],
    rewriting: [null, "harnessOpen"],
  },
  filled: {
    loading: ["ready", "applyHeld"],
    rewriting: ["ready", "applyHeld"],
    unknown: ["ready", "applyHeld"],
  },
  fillFailed: {
    loading: ["unknown", "drop"],
    rewriting: ["unknown", "drop"],
  },
  turnLine: {
    ready: [null, "logTurnLine"],
  },
  lastWatcherLeft: {
    ready: [null],
  },
  harnessIdle: {
    ready: [null, "closeHarness", "harnessClosed"],
  },
  budgetFull: {
    ready: ["unknown", "evict"],
  },
  modelChange: {
    unknown: [null, "updateMetadata"],
    loading: [null, "updateMetadata"],
    ready: [null, "changePipe", "harnessClosed", "blockedWhileTurnRuns"],
    rewriting: [null, "wait"],
    deleted: [null, "refuse"],
  },
  rewrite: {
    unknown: [null, "loadFirst"],
    loading: [null, "wait"],
    ready: ["rewriting"],
    deleted: [null, "refuse"],
  },
  rewritten: {
    rewriting: ["ready", "applyHeld"],
  },
  delete: {
    unknown: ["deleted", "retire"],
    loading: ["deleted", "retire"],
    ready: ["deleted", "closeHarness", "retire"],
    rewriting: ["deleted", "retire"],
  },
  leaseTornDown: {
    ready: [null, "harnessClosed"],
    rewriting: [null, "harnessClosed"],
  },
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: the Session Controller's event table as data.
 * A Session is Unknown (not in memory, its Replay Log may exist), Loading
 * (being filled from its file or its harness), Ready (its transcript in
 * memory), Rewriting (a rewind, reset or fork is writing a new epoch) or
 * Deleted (retired). For each event a state can meet, the table names the
 * next state and what the controller does; an event a state cannot meet is
 * a fault, which the caller logs instead of guessing a way through. Only
 * loading brings a Session into memory: a harness frame for an Unknown
 * Session is dropped, and a prompt for one starts its load.
 */
export function transition(
  state: SessionState,
  event: SessionEvent,
): Transition {
  const cell = TABLE[event][state];
  if (cell === undefined)
    return { fault: `a ${state} Session cannot meet ${event}` };
  const [next, ...effects] = cell;
  return { next: next ?? state, effects };
}
