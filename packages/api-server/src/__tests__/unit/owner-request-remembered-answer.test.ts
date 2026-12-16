// TEST_OVERVIEW: what Slack says after the owner allowed a tool call that was held for an Ask once rule. That answer is remembered, so later calls follow it without asking: the settled row says so instead of "Allowed once", and the reply after a late allow gives no time after which the step would need a new approval. A call held for a plain Ask rule keeps both.
import { describe, expect, it } from "vitest";
import {
  lateAllowAskBy,
  outcomeLine,
  type OwnerRequestView,
} from "../../modules/channels/domain/owner-request-cards.js";

function allowedCall(remembered: boolean): OwnerRequestView {
  return {
    id: "request-1",
    kind: "mcp_tool_call",
    status: "resolved",
    agentId: "agent-1",
    agentName: "vault",
    ownerSub: "user-1",
    route: "background",
    summary: "notes_write",
    host: "mcp.example.com",
    createdAt: "2026-12-13T10:00:00Z",
    expiresAt: "2026-12-13T10:30:00Z",
    resolvedAt: "2026-12-13T10:05:00Z",
    verdict: "allow_once",
    decidedBy: "user-1",
    call: {
      tool: "notes_write",
      connectionName: "Notes",
      targetLabel: null,
      arguments: null,
      templateId: null,
      argumentsValue: null,
      argumentsBytes: 0,
      ...(remembered && { remembered: true as const }),
    },
    network: null,
    search: null,
    from: null,
    refusedIn: null,
    timesToday: 1,
    restart: { path: false, host: false },
    prompt: null,
  };
}

const HOLD_WINDOW_MS = 10 * 60_000;

describe("Slack after an allow that is remembered", () => {
  // TEST_SCENARIO: the owner allows an Ask once call on its card, and another in the app. Each settled row says the answer is remembered, never "Allowed once".
  it("says the allow is remembered on the settled row", () => {
    expect(outcomeLine({ view: allowedCall(true), answeredHere: true })).toBe(
      "Allowed by you, and remembered",
    );
    expect(outcomeLine({ view: allowedCall(true), answeredHere: false })).toBe(
      "Allowed in the app by you, and remembered",
    );
  });

  // TEST_SCENARIO: a call held for a plain Ask rule is allowed once, and its row says so as before.
  it("keeps Allowed once for an answer that is not remembered", () => {
    expect(outcomeLine({ view: allowedCall(false), answeredHere: true })).toBe(
      "Allowed once by you",
    );
  });

  // TEST_SCENARIO: nobody waited any more when the owner allowed. For a remembered answer the reply names no time limit, since a new try passes whenever it comes; for an allow once it names the end of the approval.
  it("gives a late allow a time limit only when the answer is not remembered", () => {
    expect(lateAllowAskBy(allowedCall(true), HOLD_WINDOW_MS)).toBeNull();
    expect(lateAllowAskBy(allowedCall(false), HOLD_WINDOW_MS)).toBe(
      "2026-12-13T10:15:00.000Z",
    );
  });
});
