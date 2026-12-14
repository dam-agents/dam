// TEST_OVERVIEW: the "more" list of the nav tree keeps its rows still while it is open. Its order is a snapshot of the rows loaded when it opened, and only the Agent's own list read for this opening may set that order, not a list cached from an earlier opening. A row that joins later, from a later page or because the group stopped showing it, goes to the end and then keeps its place; only a Session that arrived after the snapshot waits behind "N new".
import { SessionMode, SessionType } from "api-server-api";
import { match } from "ts-pattern";
import { describe, expect, it } from "vitest";

import {
  type MoreEntry,
  moreLoad,
  type MoreRead,
  moreSections,
  placeJoinedRows,
  takeMoreSnapshot,
} from "../../modules/nav-tree/lib/more-list.js";
import type { SessionView } from "../../types.js";

const OPENED_AT = Date.parse("2026-12-07T12:00:00Z");

function session(sessionId: string, minute: number): SessionView {
  const at = new Date(Date.UTC(2026, 11, 7, 11, minute)).toISOString();
  return {
    sessionId,
    agentId: "a-1",
    type: SessionType.Regular,
    mode: SessionMode.Chat,
    createdAt: at,
    updatedAt: at,
  };
}

function entry(view: SessionView): MoreEntry {
  return {
    session: view,
    working: false,
    row: {
      agentId: view.agentId,
      sessionId: view.sessionId,
      item: null,
      pinned: false,
      open: false,
      mark: null,
    },
  };
}

const shownIds = (entries: readonly MoreEntry[], ids: readonly string[]) =>
  entries.filter((e) => ids.includes(e.session.sessionId));

const earlierIds = (sections: ReturnType<typeof moreSections>) =>
  sections.earlier.flatMap((item) =>
    match(item)
      .with({ kind: "session" }, ({ entry: one }) => [one.session.sessionId])
      .with({ kind: "runs" }, ({ runs }) =>
        runs.map((run) => run.session.sessionId),
      )
      .exhaustive(),
  );

describe("rows that join after the list opened", () => {
  // TEST_SCENARIO: the user scrolled to page 2, then a Session from page 2 gets new activity, which puts it above the floor of page 1; it was visible, so it must stay where it is and must not turn into "1 new".
  it("keeps a row from a later page in place when it gets new activity", () => {
    const pageOne = [session("s1", 50), session("s2", 40)];
    const pageTwo = session("s3", 10);
    const snapshot = takeMoreSnapshot(pageOne.map(entry), pageOne, "listed");
    const afterPageTwo = placeJoinedRows(snapshot, [
      ...pageOne.map(entry),
      entry(pageTwo),
    ]);
    const active = [...pageOne.map(entry), entry(session("s3", 55))];

    const sections = moreSections(active, afterPageTwo);

    expect(earlierIds(sections)).toEqual(["s1", "s2", "s3"]);
    expect(sections.fresh).toBe(0);
  });

  // TEST_SCENARIO: in a search the user unpins a pinned result, then clears the search; the Session was loaded when the list opened, only the group showed it, so it joins the list instead of counting as new.
  it("shows a Session the group stopped showing, not as new", () => {
    const loaded = [session("pinned", 55), session("s1", 50)];
    const entries = loaded.map(entry);
    const snapshot = takeMoreSnapshot(
      shownIds(entries, ["s1"]),
      loaded,
      "listed",
    );

    const sections = moreSections(entries, snapshot);

    expect(earlierIds(sections)).toEqual(["s1", "pinned"]);
    expect(sections.fresh).toBe(0);
  });

  // TEST_SCENARIO: a Session created while the list is open is above the floor and unknown to the snapshot; it waits behind "N new" and moves no row.
  it("counts a Session created after the snapshot as new", () => {
    const loaded = [session("s1", 50)];
    const snapshot = takeMoreSnapshot(loaded.map(entry), loaded, "listed");

    const sections = moreSections(
      [entry(session("s-new", 58)), ...loaded.map(entry)],
      snapshot,
    );

    expect(earlierIds(sections)).toEqual(["s1"]);
    expect(sections.fresh).toBe(1);
  });
});

describe("which read may set the order", () => {
  const read = (over: Partial<MoreRead>): MoreRead => ({
    listedAt: 0,
    failedAt: 0,
    asleep: false,
    answerable: true,
    fetching: false,
    ...over,
  });

  // TEST_SCENARIO: the list was open minutes ago, so its cache still holds the old rows while the read for this opening runs; those rows must not set the order, or a finished run stays under "Running now".
  it("waits while a list cached from an earlier opening is read again", () => {
    expect(
      moreLoad(
        read({ listedAt: OPENED_AT - 300_000, fetching: true }),
        OPENED_AT,
      ),
    ).toBe("waiting");
    expect(moreLoad(read({ listedAt: OPENED_AT + 800 }), OPENED_AT)).toBe(
      "current",
    );
  });

  // TEST_SCENARIO: the Agent sleeps and no wake runs (disabled, over budget, or its start failed), so its list never comes; the list fails and offers a retry instead of waiting for ever.
  it("fails when the Agent sleeps and no wake runs", () => {
    expect(
      moreLoad(
        read({
          listedAt: OPENED_AT - 300_000,
          asleep: true,
          answerable: false,
        }),
        OPENED_AT,
      ),
    ).toBe("failed");
  });

  // TEST_SCENARIO: an error left from an earlier opening says nothing about this one; only a read that failed after the list opened fails it.
  it("fails only on a read that failed after the list opened", () => {
    expect(
      moreLoad(read({ failedAt: OPENED_AT - 1, fetching: true }), OPENED_AT),
    ).toBe("waiting");
    expect(moreLoad(read({ failedAt: OPENED_AT + 1 }), OPENED_AT)).toBe(
      "failed",
    );
  });
});
