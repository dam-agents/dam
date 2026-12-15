// TEST_OVERVIEW: how the check reads headers a Restricted Agent's gateway sends raw. The owner of such an agent is shown these headers before a request leaves, so what is read must be what the upstream gets, line for line.
import { describe, expect, it } from "vitest";
import { readRawHeaders } from "../../apps/ext-authz/grpc.js";

const line = (key: string, bytes: number[] | string) => ({
  key,
  value: "",
  rawValue:
    typeof bytes === "string"
      ? new TextEncoder().encode(bytes)
      : new Uint8Array(bytes),
});

describe("the raw headers of a check", () => {
  // TEST_SCENARIO: two lines of one name are one value joined with a comma, as the gateway joins them on any other chain, and names are read in lower case.
  it("joins the lines of one name", () => {
    expect(
      readRawHeaders([
        line("X-Note", "one"),
        line("accept", "*/*"),
        line("x-note", "two"),
      ]),
    ).toEqual({
      headers: { "x-note": "one,two", accept: "*/*" },
      readable: true,
    });
  });

  // TEST_SCENARIO: a value with bytes that are not UTF-8 text cannot be shown to a person as the bytes the upstream gets, so the headers are marked unreadable; the rest of the check still reads every name.
  it("marks a value that is not text", () => {
    const read = readRawHeaders([
      line("x-note", [0x68, 0xff, 0xfe]),
      line("accept", "*/*"),
    ]);

    expect(read.readable).toBe(false);
    expect(Object.keys(read.headers)).toEqual(["x-note", "accept"]);
  });
});
