// TEST_OVERVIEW: the Slack card of a post an agent asked to make in a Slack conversation. The owner reads the message exactly as it would be posted, with nothing in it acting on the card, and answers with "Post it" or "Don't post" only; a message too long to show in full is posted from the app. The view of the approval carries the post, and once answered the card says whether it was posted.
import { describe, expect, it } from "vitest";
import {
  OWNER_REQUEST_APPROVE_ONCE_ACTION,
  OWNER_REQUEST_APPROVE_PATH_ACTION,
  OWNER_REQUEST_DENY_FOREVER_ACTION,
  OWNER_REQUEST_DENY_ONCE_ACTION,
  POST_TEXT_MAX,
  type CardRow,
  ownerCard,
  type OwnerRequestView,
} from "../../modules/channels/domain/owner-request-cards.js";
import { createOwnerRequestPorts } from "../../modules/approvals/services/owner-request-ports.js";
import {
  makeFakeApprovalsRepo,
  makePendingApprovalRow,
} from "../helpers/approvals-fakes.js";

const APP_URL = "https://dam.example.com";

function rowOf(
  overrides: Partial<OwnerRequestView> = {},
  row: Partial<Omit<CardRow, "view">> = {},
): CardRow {
  return {
    view: {
      id: "request-1",
      kind: "slack_post",
      status: "pending",
      agentId: "agent-1",
      agentName: "vault",
      ownerSub: "user-1",
      route: "background",
      summary: "Post to #launch",
      host: null,
      createdAt: "2026-12-13T10:00:00Z",
      expiresAt: "2026-12-14T10:00:00Z",
      resolvedAt: null,
      verdict: null,
      decidedBy: null,
      call: null,
      network: null,
      post: {
        conversationId: "C123",
        targetLabel: "#launch",
        text: "Hi <@U999> see <https://x.example/?d=secret|this> `code`",
      },
      search: null,
      from: null,
      parentAgentId: null,
      refusedIn: null,
      timesToday: 0,
      restart: { path: false, host: false },
      prompt: null,
      ...overrides,
    },
    nobodyWaits: false,
    dismissed: false,
    answeredHere: false,
    deciderName: null,
    ...row,
  };
}

function cardOf(row: CardRow) {
  return ownerCard({
    kind: "call",
    agentName: "vault",
    threads: [],
    rows: [row],
    appUrl: APP_URL,
  });
}

function actionIds(blocks: Record<string, unknown>[]): string[] {
  return blocks
    .filter((block) => block.type === "actions")
    .flatMap((block) => block.elements as { action_id: string }[])
    .map((element) => element.action_id);
}

describe("the card of a post the agent asked to make", () => {
  // TEST_SCENARIO: a post waits. Its card names the agent and the conversation, shows the message in a code block where the mention, the link and the backtick are escaped, and offers Post it, Don't post and Open in app, and nothing that remembers an answer.
  it("shows the message as it would be posted, with Post it and Don't post", () => {
    const card = cardOf(rowOf());
    const json = JSON.stringify(card.blocks);

    expect(card.text).toBe("vault wants to post in Slack");
    expect(json).toContain("vault wants to post in #launch");
    expect(json).toContain("&lt;@U999&gt;");
    expect(json).not.toContain("<@U999>");
    expect(json).not.toContain("<https://x.example");
    expect(json).toContain("ˋcodeˋ");
    expect(json).toContain("To: #launch");
    expect(json).toContain('"Post it"');
    expect(json).toContain('"Don\'t post"');
    expect(actionIds(card.blocks)).toEqual([
      OWNER_REQUEST_APPROVE_ONCE_ACTION,
      OWNER_REQUEST_DENY_ONCE_ACTION,
      "owner-request:open",
    ]);
    expect(actionIds(card.blocks)).not.toContain(
      OWNER_REQUEST_APPROVE_PATH_ACTION,
    );
    expect(actionIds(card.blocks)).not.toContain(
      OWNER_REQUEST_DENY_FOREVER_ACTION,
    );
  });

  // TEST_SCENARIO: Slack gave no name for the conversation. The card links it by its id, which Slack shows by name.
  it("links a conversation without a name by its id", () => {
    const json = JSON.stringify(
      cardOf(
        rowOf({
          post: { conversationId: "C777", targetLabel: null, text: "hello" },
        }),
      ).blocks,
    );
    expect(json).toContain("To: <#C777>");
  });

  // TEST_SCENARIO: the message does not fit on the card. The card says to read it in the app and offers no Post it, so nobody posts what they did not read.
  it("offers no Post it for a message it cannot show in full", () => {
    const card = cardOf(
      rowOf({
        post: {
          conversationId: "C123",
          targetLabel: "#launch",
          text: "x".repeat(POST_TEXT_MAX + 1),
        },
      }),
    );
    expect(JSON.stringify(card.blocks)).toContain("too long to show here");
    expect(actionIds(card.blocks)).toEqual([
      OWNER_REQUEST_DENY_ONCE_ACTION,
      "owner-request:open",
    ]);
  });

  // TEST_SCENARIO: the owner answered on the card, in the app, or not at all. The settled row says Posted, Not posted or Expired, never "Allowed once", and offers no button.
  it("says whether an answered post was posted", () => {
    const settled = (
      overrides: Partial<OwnerRequestView>,
      row: Partial<Omit<CardRow, "view">> = {},
    ) =>
      cardOf(
        rowOf(
          { resolvedAt: "2026-12-13T10:05:00Z", post: undefined, ...overrides },
          row,
        ),
      );
    const posted = settled(
      { status: "resolved", verdict: "allow_once", decidedBy: "user-1" },
      { answeredHere: true },
    );
    expect(JSON.stringify(posted.blocks)).toContain("Posted: answered by you");
    expect(actionIds(posted.blocks)).toEqual([]);

    const refused = settled({
      status: "resolved",
      verdict: "deny_once",
      decidedBy: "user-1",
    });
    expect(JSON.stringify(refused.blocks)).toContain(
      "Not posted: answered in the app by you",
    );

    const expired = settled({ status: "expired" });
    expect(JSON.stringify(expired.blocks)).toContain(
      "Expired: the message was not posted",
    );
    expect(JSON.stringify(expired.blocks)).not.toContain("Allowed");
  });
});

describe("the card view of a post approval", () => {
  // TEST_SCENARIO: a waiting post approval. Its view carries the conversation, its name and the text, and the background route it was filed on.
  it("carries the post", async () => {
    const fake = makeFakeApprovalsRepo();
    fake.setInitial(
      makePendingApprovalRow({
        id: "request-1",
        type: "slack_post",
        status: "pending",
        ownerRoute: "background",
        payload: {
          kind: "slack_post",
          conversationId: "C123",
          teamId: "T1",
          targetLabel: "#launch",
          text: "hello",
          key: "k".repeat(64),
        },
      }),
    );
    const view = await createOwnerRequestPorts({
      repo: fake.repo,
      waiters: { count: () => 0 } as never,
      releaseTurnWaits: async () => 0 as never,
      promotionRulesOf: async () => [],
    }).view("request-1");

    expect(view?.route).toBe("background");
    expect(view?.post).toEqual({
      conversationId: "C123",
      targetLabel: "#launch",
      text: "hello",
    });
  });
});
