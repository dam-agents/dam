// TEST_OVERVIEW: the texts the agent reads when the gateway refuses a tool call name the operation that decided it, when a rule of one operation of the tool did: a blocked call ("the close operation of the tool "issue_write" is blocked"), a remembered deny ("a close of "issue_write" was denied before"), a call the gateway could not decide, and a held call that will not be made. A shape of the arguments nothing knows is an unknown operation. A call decided as the whole tool keeps the wording it had, and no text names how the decision is made.
import { describe, expect, it } from "vitest";
import {
  heldToolCallRefusal,
  refusedToolCalls,
  undecidedToolCalls,
} from "../../modules/approvals/domain/tool-access-refusal.js";

const LIMIT = { host: "api.githubcopilot.com", connectionName: "github" };

const messageOf = (refusal: { body: string }): string => {
  const body = JSON.parse(refusal.body);
  return (Array.isArray(body) ? body[0] : body).error.message;
};

describe("a refusal of a tool call", () => {
  // TEST_SCENARIO: a rule of the close operation blocks a call of issue_write. The text names the operation of the tool, and says who can change it.
  it("names the operation that blocked it", () => {
    const text = messageOf(
      refusedToolCalls(LIMIT, {
        refused: [{ tool: "issue_write", operation: "close" }],
        ids: [1],
        batch: false,
      }),
    );
    expect(text).toBe(
      "Refused by the platform's egress gateway, not by api.githubcopilot.com: the close operation of the tool \"issue_write\" is blocked for this agent on the Connection \"github\", so the call was not made. Only the Connection's owner can change that, in this agent's tool access for the Connection, in the agent's Connections.",
    );
  });

  // TEST_SCENARIO: an Ask once rule of the close operation remembers a deny. The text names the operation and says a close was denied before, and when.
  it("names the operation of a remembered deny", () => {
    const text = messageOf(
      refusedToolCalls(LIMIT, {
        refused: [{ tool: "issue_write", operation: "close" }],
        ids: [1],
        batch: false,
        deniedBefore: { answeredAt: "2026-12-06T10:00:00Z" },
      }),
    );
    expect(text).toContain(
      'the close operation of the tool "issue_write" is blocked for this agent on the Connection "github": a close of "issue_write" was denied before, at 2026-12-06T10:00:00Z, and its rule is Ask once',
    );
  });

  // TEST_SCENARIO: a tool with no operations is refused, and a remembered deny of it, with the wording they had before operations: the tool alone, and "a call of it".
  it("keeps the wording of a tool with no operations", () => {
    expect(
      messageOf(
        refusedToolCalls(LIMIT, {
          refused: [{ tool: "notes_write" }],
          ids: [1],
          batch: false,
          deniedBefore: { answeredAt: "T" },
        }),
      ),
    ).toContain(
      'the tool "notes_write" is blocked for this agent on the Connection "github": a call of it was denied before, at T,',
    );
    expect(
      messageOf(
        refusedToolCalls(LIMIT, {
          refused: [{ tool: "a" }, { tool: "b" }],
          ids: [1],
          batch: true,
        }),
      ),
    ).toContain('the tools "a", "b" are blocked');
  });

  // TEST_SCENARIO: a batch refuses two tools, one by a rule of an operation; each is named, the one with its operation. An unknown operation is named as such.
  it("names the operations of several refused tools, the unknown one too", () => {
    expect(
      messageOf(
        refusedToolCalls(LIMIT, {
          refused: [
            { tool: "issue_write", operation: "close" },
            { tool: "notes_write" },
          ],
          ids: [1, 2],
          batch: true,
        }),
      ),
    ).toContain(
      'the tools "issue_write" (the close operation), "notes_write" are blocked',
    );
    expect(
      messageOf(
        refusedToolCalls(LIMIT, {
          refused: [{ tool: "issue_write", operation: "unknown" }],
          ids: [1],
          batch: false,
        }),
      ),
    ).toContain('an unknown operation of the tool "issue_write" is blocked');
  });

  // TEST_SCENARIO: the gateway cannot decide a call of issue_write that closes and relabels. The retry text names both operations; a call of a tool with no operations keeps "this call's tool access".
  it("names the operations of a call it could not decide", () => {
    expect(
      messageOf(
        undecidedToolCalls(LIMIT, {
          ids: [1],
          batch: false,
          call: { tool: "issue_write", operations: ["close", "label"] },
        }),
      ),
    ).toContain(
      'could not decide the tool access of the close and label operations of the tool "issue_write" just now',
    );
    expect(
      messageOf(
        undecidedToolCalls(LIMIT, {
          ids: [1],
          batch: false,
          call: { tool: "notes_write", operations: [] },
        }),
      ),
    ).toContain("could not decide this call's tool access just now");
  });

  // TEST_SCENARIO: a call held for a rule of the close operation is denied; the text names the operation beside the tool. No text names how the gateway decides.
  it("names the operation of a held call that will not be made", () => {
    const text = messageOf(
      heldToolCallRefusal(
        LIMIT,
        { tool: "issue_write", operation: "close", id: 1 },
        "denied",
        300,
      ),
    );
    expect(text).toContain(
      'the owner denied this call of "issue_write" (the close operation) on the Connection "github"',
    );
    expect(text).not.toMatch(/OPA|Rego|sidecar|policy/);
  });
});
