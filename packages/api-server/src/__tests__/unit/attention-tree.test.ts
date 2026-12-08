// TEST_OVERVIEW: the left nav tree of one owner, read from the attention record. Each owned Agent gets one group, also an Agent with no rows. A group holds the three Sessions the owner prompted most recently, never a pinned one, and counts every other unpinned row behind "N more". Unread and failed count only Sessions the owner wrote in, failed only while the owner has not seen the Session since, and working counts every Session.
import { describe, expect, it } from "vitest";

import { attentionTree } from "../../modules/attention/domain/tree.js";
import type { AttentionRecordRow } from "../../modules/attention/domain/types.js";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));

function row(
  sessionId: string,
  fields: Partial<AttentionRecordRow> = {},
): AttentionRecordRow {
  return {
    agentId: "agent-a",
    sessionId,
    ownerSub: "owner-1",
    mode: "chat",
    type: "regular",
    title: null,
    scheduleId: null,
    threadTs: null,
    harness: null,
    createdAt: at(0),
    activityAt: at(1),
    seenAt: at(1),
    working: false,
    failed: false,
    promptedAt: null,
    ...fields,
  };
}

const noPins = new Set<string>();

const ids = (rows: readonly AttentionRecordRow[]) =>
  rows.map((r) => r.sessionId);

describe("attention tree", () => {
  // TEST_SCENARIO: the UI draws every group from one answer, so an owned Agent with no rows still gets a group, and a row of an Agent the owner does not own gets none.
  it("gives each owned agent a group, also one with no rows", () => {
    const tree = attentionTree(
      ["agent-a", "agent-b"],
      [row("s1", { promptedAt: at(5) }), row("x1", { agentId: "agent-z" })],
      noPins,
    );
    expect(tree.map((agent) => agent.agentId)).toEqual(["agent-a", "agent-b"]);
    expect(tree[1]).toEqual({
      agentId: "agent-b",
      recent: [],
      more: { total: 0, unread: 0, failed: 0, working: 0 },
    });
  });

  // TEST_SCENARIO: the recent rows are the Sessions the owner prompted, newest prompt first, at most three. A pinned Session shows from the pins, so it is never a recent row and never counted, and the next prompted Session takes its place.
  it("keeps the three newest prompted sessions, pinned ones left out", () => {
    const rows = [
      row("s1", { promptedAt: at(1) }),
      row("s2", { promptedAt: at(2) }),
      row("s3", { promptedAt: at(3) }),
      row("s4", { promptedAt: at(4) }),
      row("s5", { promptedAt: at(5) }),
      row("never"),
    ];
    const [unpinned] = attentionTree(["agent-a"], rows, noPins);
    expect(ids(unpinned?.recent ?? [])).toEqual(["s5", "s4", "s3"]);
    expect(unpinned?.more.total).toBe(3);

    const [pinned] = attentionTree(["agent-a"], rows, new Set(["agent-a:s4"]));
    expect(ids(pinned?.recent ?? [])).toEqual(["s5", "s3", "s2"]);
    expect(pinned?.more.total).toBe(2);
  });

  // TEST_SCENARIO: a scheduled run nobody replied to has new activity and may have failed, but the owner never wrote in it. It adds to the total and never to unread or failed.
  it("counts an unanswered scheduled run in the total only", () => {
    const [agent] = attentionTree(
      ["agent-a"],
      [
        row("run", {
          type: "schedule_cron",
          activityAt: at(9),
          seenAt: null,
          failed: true,
        }),
      ],
      noPins,
    );
    expect(agent?.recent).toEqual([]);
    expect(agent?.more).toEqual({ total: 1, unread: 0, failed: 0, working: 0 });
  });

  // TEST_SCENARIO: a failed Session counts as failed until the owner opens it. Once they have seen it since its last activity it stops counting, while the row still says failed.
  it("stops counting a failed session the owner has seen since", () => {
    const recent = [1, 2, 3].map((n) =>
      row(`r${n}`, { promptedAt: at(10 + n) }),
    );
    const [agent] = attentionTree(
      ["agent-a"],
      [
        ...recent,
        row("unseen", {
          promptedAt: at(1),
          failed: true,
          activityAt: at(5),
          seenAt: at(4),
        }),
        row("seen", {
          promptedAt: at(2),
          failed: true,
          activityAt: at(5),
          seenAt: at(6),
        }),
      ],
      noPins,
    );
    expect(agent?.more).toEqual({ total: 2, unread: 1, failed: 1, working: 0 });
  });

  // TEST_SCENARIO: working shows that something runs behind "N more", whoever started it, so it counts every Session type, prompted or not.
  it("counts working sessions of any type", () => {
    const recent = [1, 2, 3].map((n) =>
      row(`r${n}`, { promptedAt: at(10 + n) }),
    );
    const [agent] = attentionTree(
      ["agent-a"],
      [
        ...recent,
        row("chat", { promptedAt: at(1), working: true }),
        row("slack", { type: "channel_slack", working: true }),
      ],
      noPins,
    );
    expect(agent?.more).toEqual({ total: 2, unread: 0, failed: 0, working: 2 });
  });
});
