// TEST_OVERVIEW: A caller on an Agent runtime's tRPC socket sends one call or a batch in each message. The relay screens every call against what the caller holds on that Agent: a call it may make passes unchanged, a call it may not is taken out and answered with a FORBIDDEN error for its id, so the runtime never sees it, and a message left with no call sends nothing.
import { describe, expect, it } from "vitest";
import type { Permission } from "api-server-api";
import { screenRuntimeFrame } from "../../apps/api-server/agent-proxies/runtime-trpc-frames.js";
import { runtimePermissionOf } from "../../apps/api-server/access/runtime-calls.js";

const HELD: ReadonlySet<Permission> = new Set(["sessions:manage"]);

const mayCall = (path: string) => {
  const needs = runtimePermissionOf(path);
  return needs !== null && HELD.has(needs);
};

describe("a caller on the runtime's tRPC socket", () => {
  // TEST_SCENARIO: Calls the caller may make pass unchanged, so the runtime answers them as for the owner; a keep-alive ping passes too.
  it("passes calls the caller may make", () => {
    const frame = JSON.stringify([
      { id: 1, method: "query", params: { path: "sessions.list", input: {} } },
      { id: 2, method: "subscription.stop" },
    ]);
    expect(screenRuntimeFrame(frame, mayCall)).toEqual({
      forward: frame,
      refusals: [],
    });
    expect(screenRuntimeFrame("PING", mayCall).forward).toBe("PING");
  });

  // TEST_SCENARIO: A call the caller may not make is taken out of the message and answered with a FORBIDDEN error for its id, so the client's call fails as it would over HTTP, and the rest of the batch still reaches the runtime.
  it("answers a refused call and forwards the rest", () => {
    const screened = screenRuntimeFrame(
      JSON.stringify([
        {
          id: 1,
          jsonrpc: "2.0",
          method: "mutation",
          params: { path: "skills.writeLocal", input: {} },
        },
        { id: 2, method: "mutation", params: { path: "files.write" } },
      ]),
      mayCall,
    );
    expect(JSON.parse(screened.forward!)).toEqual([
      { id: 2, method: "mutation", params: { path: "files.write" } },
    ]);
    expect(screened.refusals.map((r) => JSON.parse(r))).toEqual([
      {
        id: 1,
        jsonrpc: "2.0",
        error: expect.objectContaining({
          code: -32003,
          data: expect.objectContaining({
            code: "FORBIDDEN",
            path: "skills.writeLocal",
          }),
        }),
      },
    ]);
  });

  // TEST_SCENARIO: A message whose only call is refused sends nothing to the runtime.
  it("forwards nothing when every call is refused", () => {
    const screened = screenRuntimeFrame(
      JSON.stringify({
        id: 3,
        method: "subscription",
        params: { path: "skills.writeLocal" },
      }),
      mayCall,
    );
    expect(screened.forward).toBeNull();
    expect(screened.refusals).toHaveLength(1);
  });
});
