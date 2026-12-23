// TEST_OVERVIEW: what the row of a background card says once every request in it has its answer. An answered row no longer says "blocked", and a request closed because the agent stopped waiting says so, never "Denied".
import { describe, expect, it } from "vitest";
import {
  type CardRow,
  hostRow,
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
      parentAgentId: null,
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

  // TEST_SCENARIO: a Restricted Agent's search approval closes when the agent stops waiting. Its row says that, never "Denied": nobody refused the search.
  it("says a closed search was closed because the agent stopped waiting", () => {
    const closed = JSON.stringify(
      hostRow(
        [
          rowOf({
            ...ANSWERED,
            verdict: "deny_once",
            decidedBy: "system:client-gone",
          }),
        ],
        APP_URL,
      ),
    );
    expect(closed).toContain("Closed: the agent stopped waiting");
    expect(closed).not.toContain("Denied");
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
});
