/**
 * TEST_OVERVIEW: An agent's wish to post once into a Slack conversation it is
 * not connected to is filed as an approval for its owner and nothing more.
 * The same post asked again joins the approval that waits, an agent holds a
 * limited number of them, and a waiting approval holds its text back from
 * every other conversation until it is answered or ends.
 */
import { describe, expect, it } from "vitest";
import {
  createOutsidePostRequests,
  OUTSIDE_POST_REQUESTS_PENDING_MAX,
} from "../../modules/approvals/services/outside-post-requests.js";
import type { PendingApprovalRow } from "../../modules/approvals/domain/types.js";

const WINDOW_SECONDS = 24 * 60 * 60;

function requests() {
  let now = Date.parse("2026-12-01T10:00:00Z");
  const rows: PendingApprovalRow[] = [];
  const posts = createOutsidePostRequests({
    repo: {
      insertPending: async (input) => {
        rows.push({
          ...input,
          createdAt: new Date(now),
          resolvedAt: null,
          verdict: null,
          decidedBy: null,
          status: "pending",
          deliveredAt: null,
        });
        return true;
      },
      findActivePendingSlackPost: async ({ agentId, key }) =>
        rows.find(
          (row) =>
            row.agentId === agentId &&
            row.status === "pending" &&
            row.payload.kind === "slack_post" &&
            row.payload.key === key &&
            row.expiresAt.getTime() > now,
        ) ?? null,
      listPendingForInstance: async (agentId, opts) =>
        rows.filter(
          (row) =>
            row.agentId === agentId &&
            (opts?.status === undefined || row.status === opts.status),
        ),
    },
    agentId: "agent-1",
    ownerSub: "kc|owner-1",
    windowSeconds: WINDOW_SECONDS,
    now: () => now,
  });
  return {
    rows,
    posts,
    advance: (ms: number) => {
      now += ms;
    },
    deny: (id: string) => {
      const row = rows.find((r) => r.id === id);
      if (row) row.status = "resolved";
    },
  };
}

const post = (text: string, conversationId = "C-GENERAL") => ({
  conversationId,
  teamId: "T-1",
  label: "#general",
  text,
});

describe("requests to post outside the connected conversations", () => {
  /**
   * TEST_SCENARIO: The approval takes the background route, so the owner's
   * Slack card sweep places it like any request no turn waits for.
   */
  it("files one approval that keeps the exact text and the target", async () => {
    const h = requests();
    const filed = await h.posts.request(post("release is out"));
    expect(filed).toMatchObject({ kind: "filed", joined: false });
    expect(h.rows).toMatchObject([
      {
        type: "slack_post",
        agentId: "agent-1",
        status: "pending",
        ownerRoute: "background",
        payload: {
          kind: "slack_post",
          conversationId: "C-GENERAL",
          targetLabel: "#general",
          text: "release is out",
        },
      },
    ]);
  });

  /**
   * TEST_SCENARIO: A waiting approval holds its text back from other
   * conversations, so an unattended run cannot post the message somewhere
   * else in the meantime. Once the owner answers, the text is free again: a
   * denied post must not block the same words in the agent's own channel.
   */
  it("holds the text back while the approval waits, and no longer once it is answered", async () => {
    const h = requests();
    const filed = await h.posts.request(post("release is out"));
    expect(await h.posts.waitingFor("release  is out ")).toEqual({
      conversationId: "C-GENERAL",
    });
    expect(await h.posts.waitingFor("something else")).toBeNull();
    if (filed.kind !== "filed") throw new Error("not filed");
    h.deny(filed.approvalId);
    expect(await h.posts.waitingFor("release is out")).toBeNull();
  });

  /**
   * TEST_SCENARIO: The cap counts only approvals that still wait. Answered
   * and ended ones do not count, so an agent that asked ten times over a week
   * is not refused for good.
   */
  it("caps the approvals that wait, not the ones already answered or ended", async () => {
    const h = requests();
    for (let i = 0; i < OUTSIDE_POST_REQUESTS_PENDING_MAX; i++)
      await h.posts.request(post(`post ${String(i)}`));
    expect(await h.posts.request(post("one more"))).toEqual({
      kind: "too-many",
    });
    h.advance((WINDOW_SECONDS + 1) * 1000);
    expect(await h.posts.request(post("one more"))).toMatchObject({
      kind: "filed",
    });
  });
});
