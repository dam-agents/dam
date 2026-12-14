import { describe, it, expect } from "vitest";
import { TRPCError } from "@trpc/server";
import { textTool } from "../../apps/harness-api-server/mcp-endpoint.js";

// TEST_OVERVIEW: the wrapper a platform tool answers through: a result is the formatter's text, and a failure is an error result that carries the reason, a missing thing marked as not found.
describe("textTool wrapper", () => {
  it("wraps a successful call with the formatter output", async () => {
    const res = await textTool(
      "fallback",
      async () => ({ count: 3 }),
      (r) => `count=${r.count}`,
    );
    expect(res.isError).toBeUndefined();
    expect(res.content[0].text).toBe("count=3");
  });

  it("prefixes NOT_FOUND with 'not found:'", async () => {
    const res = await textTool(
      "fallback",
      async () => {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: 'skill source "ghost" not found',
        });
      },
      () => "ok",
    );
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("not found:");
    expect(res.content[0].text).toContain("ghost");
  });

  it("surfaces other TRPCError messages plainly", async () => {
    const res = await textTool(
      "fallback",
      async () => {
        throw new TRPCError({ code: "FORBIDDEN", message: "denied" });
      },
      () => "ok",
    );
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toBe("denied");
  });

  it("falls back to err.message for plain Error", async () => {
    const res = await textTool(
      "fallback",
      async () => {
        throw new Error("disk full");
      },
      () => "ok",
    );
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toBe("disk full");
  });

  it("uses the provided fallback for non-Error throwables", async () => {
    const res = await textTool(
      "fallback",
      async () => {
        throw "weird";
      },
      () => "ok",
    );
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toBe("fallback");
  });
});
