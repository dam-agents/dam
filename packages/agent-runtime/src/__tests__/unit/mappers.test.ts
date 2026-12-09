import { AUTH_ERROR_HINT } from "api-server-api";
import { describe, it, expect } from "vitest";

import {
  rewriteAuthError,
  rewriteCwd,
} from "../../modules/acp/domain/mappers.js";
import { listingFailureMessage } from "../../modules/model-catalog/domain/listing-failure.js";

describe("rewriteAuthError", () => {
  it("prepends hint when error.message contains authentication_error", () => {
    const input = JSON.stringify({
      id: 1,
      error: { message: "authentication_error: bad key" },
    });
    const out = JSON.parse(rewriteAuthError(input));
    expect(out.error.message).toBe(
      `${AUTH_ERROR_HINT}\n\nError: authentication_error: bad key`,
    );
  });

  it("prepends hint on sessionUpdate text content", () => {
    const input = JSON.stringify({
      method: "session/update",
      params: {
        update: {
          content: { type: "text", text: "authentication_error occurred" },
        },
      },
    });
    const out = JSON.parse(rewriteAuthError(input));
    expect(out.params.update.content.text).toBe(
      `${AUTH_ERROR_HINT}\n\nError: authentication_error occurred`,
    );
  });

  it("leaves the router's 403 permission copy alone", () => {
    const denied = listingFailureMessage("IBM LiteLLM", {
      kind: "rejected-key",
      httpStatus: 403,
    });
    const input = JSON.stringify({
      error: {
        message: `Model request failed: 403 {"error":{"message":"${denied}","type":"invalid_request_error"}}`,
        type: "invalid_request_error",
      },
    });
    expect(rewriteAuthError(input)).toBe(input);
    expect(rewriteAuthError(input)).not.toContain("replace the key");
  });

  it("leaves unrelated frames untouched", () => {
    const input = JSON.stringify({ id: 1, result: { ok: true } });
    expect(rewriteAuthError(input)).toBe(input);
  });

  it("passes non-JSON through unchanged", () => {
    expect(rewriteAuthError("not json")).toBe("not json");
  });
});

describe("rewriteCwd", () => {
  it("replaces params.cwd with the pod working dir", () => {
    const out = rewriteCwd(
      { params: { cwd: ".", mcpServers: [] } },
      "/pod/work",
    );
    expect(out.params.cwd).toBe("/pod/work");
    expect(out.params.mcpServers).toEqual([]);
  });

  it("leaves frames without params.cwd untouched", () => {
    const frame = { params: { sessionId: "s" } };
    expect(rewriteCwd(frame, "/pod/work")).toEqual(frame);
  });

  it("leaves frames with no params untouched", () => {
    const frame = { id: 1, method: "x" };
    expect(rewriteCwd(frame, "/pod/work")).toEqual(frame);
  });
});
