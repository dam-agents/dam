// TEST_OVERVIEW: the title of a background card's row once every request in it was answered, and the note a press leaves in a card. An answered row no longer says "blocked", and the note is a line of normal size with a warning sign, so the owner sees that a press did nothing.
import { describe, expect, it } from "vitest";
import {
  type CardRow,
  hostRow,
  ownerCard,
  type OwnerRequestView,
} from "../../modules/channels/domain/owner-request-cards.js";

const APP_URL = "https://dam.example.com";

function rowOf(overrides: Partial<OwnerRequestView>): CardRow {
  return {
    view: {
      id: "request-1",
      kind: "web_search",
      status: "pending",
      agentId: "agent-1",
      agentName: "vault",
      ownerSub: "user-1",
      route: "background",
      summary: "Web search: dam release notes",
      host: "web search",
      createdAt: "2026-12-13T10:00:00Z",
      expiresAt: "2026-12-13T10:30:00Z",
      resolvedAt: null,
      verdict: null,
      decidedBy: null,
      call: null,
      network: null,
      search: { query: "dam release notes", followUps: 0, flagged: null },
      from: null,
      refusedIn: null,
      timesToday: 1,
      restart: { path: false, host: false },
      prompt: null,
      ...overrides,
    },
    nobodyWaits: true,
    dismissed: false,
    answeredHere: true,
    deciderName: null,
  };
}

const ANSWERED = {
  status: "resolved" as const,
  verdict: "allow_once" as const,
  decidedBy: "user-1",
  resolvedAt: "2026-12-13T10:05:00Z",
};

const NETWORK = {
  kind: "ext_authz" as const,
  host: "api.example.com",
  search: null,
  network: {
    method: "GET",
    host: "api.example.com",
    port: null,
    path: "/v1",
    query: null,
  },
};

describe("a background card row after its answer", () => {
  // TEST_SCENARIO: a web search waits under "Web search blocked"; once allowed, its row reads "Web search" above "Allowed once by you".
  it("titles an answered web search without blocked", () => {
    expect(JSON.stringify(hostRow([rowOf({})], APP_URL))).toContain(
      "Web search blocked",
    );
    const answered = JSON.stringify(hostRow([rowOf(ANSWERED)], APP_URL));
    expect(answered).toContain('"Web search"');
    expect(answered).not.toContain("blocked");
    expect(answered).toContain("Allowed once by you");
  });

  // TEST_SCENARIO: a network request waits under "Blocked on <host>"; once answered, its row reads "Request to <host>".
  it("titles an answered network request by its host", () => {
    expect(JSON.stringify(hostRow([rowOf(NETWORK)], APP_URL))).toContain(
      "Blocked on api.example.com",
    );
    const answered = JSON.stringify(
      hostRow([rowOf({ ...NETWORK, ...ANSWERED })], APP_URL),
    );
    expect(answered).toContain("Request to api.example.com");
    expect(answered).not.toContain("Blocked on");
  });

  // TEST_SCENARIO: a press that changed nothing leaves its note in the card as a section with a warning sign, not as small context text.
  it("draws a press's note as a line with a warning sign", () => {
    const { blocks } = ownerCard({
      kind: "background",
      agentName: "vault",
      threads: [],
      rows: [rowOf({})],
      appUrl: APP_URL,
      note: "Already answered.",
    });
    const note = blocks.find((block) =>
      JSON.stringify(block).includes("Already answered."),
    );
    expect(note?.type).toBe("section");
    expect(JSON.stringify(note)).toContain("⚠️ Already answered.");
  });
});
