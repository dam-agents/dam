// TEST_OVERVIEW: the parts of a request path that a security log may carry. A query can hold a signed link's signature or a token a caller put there, so the log keeps the path and the names of its parameters, and never a value, whatever the query looks like.
import { describe, expect, it } from "vitest";
import { auditPath } from "../../modules/approvals/domain/audit-path.js";

describe("the path a security log keeps", () => {
  // TEST_SCENARIO: a path with no query, and one that ends at a bare question mark, keep the path alone: the question mark named nothing.
  it("keeps a path with no query, or an empty one", () => {
    expect(auditPath("/v1/x")).toEqual({ path: "/v1/x" });
    expect(auditPath("/v1/x?")).toEqual({ path: "/v1/x" });
    expect(auditPath("/")).toEqual({ path: "/" });
  });

  // TEST_SCENARIO: a signed link names its signature in the query, and the value must not reach a log line. The names are kept in the order they are sent, without repeats, and a name sent twice is named once.
  it("keeps the parameter names and drops their values", () => {
    expect(
      auditPath("/f?X-Amz-Signature=s3cr3t&X-Amz-Date=20261204&sig=s3cr3t"),
    ).toEqual({
      path: "/f",
      queryParameters: ["X-Amz-Signature", "X-Amz-Date", "sig"],
    });
    expect(auditPath("/f?a=1&a=2")).toEqual({
      path: "/f",
      queryParameters: ["a"],
    });
  });

  // TEST_SCENARIO: a value is never read as a name: a question mark or an equals sign inside a value, or a name with no value, keeps the split where the request put it.
  it("splits the query where the request put the separators", () => {
    expect(auditPath("/f?a=/x?token=s3cr3t")).toEqual({
      path: "/f",
      queryParameters: ["a"],
    });
    expect(auditPath("/f?token=s3cr3t")).toEqual({
      path: "/f",
      queryParameters: ["token"],
    });
    expect(auditPath("/f?=s3cr3t&flag&b=2")).toEqual({
      path: "/f",
      queryParameters: ["flag", "b"],
    });
  });

  // TEST_SCENARIO: an encoded separator inside a value is still the value: the query is split before anything is decoded, so an escaped ampersand or equals sign never adds a name.
  it("keeps an encoded separator inside the value", () => {
    expect(auditPath("/f?a=x%26y%3Dz&b=2")).toEqual({
      path: "/f",
      queryParameters: ["a", "b"],
    });
  });
});
