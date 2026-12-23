import { describe, it, expect } from "vitest";
import {
  buildExtAuthzSynthFrame,
  buildWebSearchSynthFrame,
  syntheticSessionId,
} from "../../modules/approvals/infrastructure/acp-frames.js";

describe("buildExtAuthzSynthFrame", () => {
  it("emits a JSON-RPC request (with `id`), not a notification", () => {
    const frame = JSON.parse(
      buildExtAuthzSynthFrame({
        approvalId: "abc-123",
        host: "example.com",
        port: undefined,
        method: "GET",
        path: "/v1/foo",
        parentAgentId: null,
      }),
    );
    expect(frame.jsonrpc).toBe("2.0");
    expect(frame.id).toBe("abc-123");
    expect(frame.method).toBe("session/request_permission");
  });

  it("uses the synth session id so the UI diverts to the inbox", () => {
    const frame = JSON.parse(
      buildExtAuthzSynthFrame({
        approvalId: "abc-123",
        host: "example.com",
        port: undefined,
        method: "POST",
        path: "/x",
        parentAgentId: null,
      }),
    );
    expect(frame.params.sessionId).toBe(syntheticSessionId("abc-123"));
  });
});

// TEST_SCENARIO: a sub-agent asks for what its parent may not reach either. The prompt offers "Allow permanently", which opens the parent too, so its title says whom the answer is for. A request of one Agent alone names no parent.
describe("a prompt whose answer is for a sub-agent and its parent", () => {
  const titleOf = (frame: string): string =>
    JSON.parse(frame).params.toolCall.title;
  const request = (parentAgentId: string | null) =>
    titleOf(
      buildExtAuthzSynthFrame({
        approvalId: "abc-123",
        host: "example.com",
        port: undefined,
        method: "GET",
        path: "/x",
        parentAgentId,
      }),
    );
  const search = (parentAgentId: string | null) =>
    titleOf(
      buildWebSearchSynthFrame({
        approvalId: "abc-123",
        query: "dam news",
        flagged: null,
        parentAgentId,
      }),
    );

  it("says so in its title", () => {
    expect(request("builder")).toBe(
      "For this agent and its parent: GET example.com/x",
    );
    expect(search("builder")).toBe(
      "For this agent and its parent: Web search: dam news",
    );
    expect(request(null)).toBe("GET example.com/x");
    expect(search(null)).toBe("Web search: dam news");
  });
});
