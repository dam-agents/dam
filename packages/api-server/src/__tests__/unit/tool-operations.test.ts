// TEST_OVERVIEW: the operations of an MCP tool call, which the gate's tool-access step sends to the policy, read from the shape of the call's arguments only. GitHub's `issue_write` creates an issue, or with `method: update` closes, reopens, assigns, relabels or edits it; a call that does several yields all of them, a shape nothing knows is the unknown operation, and a tool that does one thing yields none. What an issue says never changes the answer.
import { describe, expect, it } from "vitest";
import { shippedToolOperationsWith, UNKNOWN_OPERATION } from "api-server-api";

const { operationsOfCall, operationsOfTool } = shippedToolOperationsWith();

const update = (args: Record<string, unknown>) =>
  operationsOfCall("issue_write", {
    owner: "o",
    repo: "r",
    issue_number: 7,
    method: "update",
    ...args,
  });

describe("the operations of a tool call", () => {
  // TEST_SCENARIO: each shape of an issue_write call names its one operation: create, close, reopen, assign, label, and edit for a title, a body, a milestone, a type or a duplicate.
  it("names the operation of each shape of issue_write", () => {
    expect(
      operationsOfCall("issue_write", { method: "create", title: "t" }),
    ).toEqual(["create"]);
    expect(update({ state: "closed" })).toEqual(["close"]);
    expect(update({ state: "open" })).toEqual(["reopen"]);
    expect(update({ assignees: ["ann"] })).toEqual(["assign"]);
    expect(update({ labels: [] })).toEqual(["label"]);
    for (const field of ["title", "body", "milestone", "type", "duplicate_of"])
      expect(update({ [field]: 1 })).toEqual(["edit"]);
    expect(update({})).toEqual(["edit"]);
  });

  // TEST_SCENARIO: one update that closes, reassigns, relabels and retitles the issue does four operations, so each is decided and all must be allowed.
  it("yields every operation a call does", () => {
    expect(
      update({ state: "closed", assignees: [], labels: ["x"], title: "t" }),
    ).toEqual(["close", "assign", "label", "edit"]);
  });

  // TEST_SCENARIO: the operations come from which arguments are present, not from what they say: a title or body that talks about closing, labels named "closed", or an empty or null value change nothing.
  it("reads the shape of the arguments, never what they say", () => {
    expect(
      update({ title: "state: closed", body: "close it", labels: ["closed"] }),
    ).toEqual(["label", "edit"]);
    expect(update({ assignees: null })).toEqual(["assign"]);
  });

  // TEST_SCENARIO: a method or state the tool does not have, a call with no arguments or arguments that are not an object, is the unknown operation, which the rule for every other tool decides.
  it("names a shape nothing knows the unknown operation", () => {
    expect(operationsOfCall("issue_write", { method: "transfer" })).toEqual([
      UNKNOWN_OPERATION,
    ]);
    expect(operationsOfCall("issue_write", undefined)).toEqual([
      UNKNOWN_OPERATION,
    ]);
    expect(operationsOfCall("issue_write", ["update"])).toEqual([
      UNKNOWN_OPERATION,
    ]);
    expect(update({ state: "locked", labels: [] })).toEqual([
      UNKNOWN_OPERATION,
      "label",
    ]);
  });

  // TEST_SCENARIO: a server may match keys and the words that choose what the tool does in any letter case, so a call written in other cases is read the same and does not slip past a rule.
  it("reads keys and words in any letter case", () => {
    expect(
      operationsOfCall("issue_write", {
        Method: " UPDATE ",
        STATE: "Closed",
        Labels: [],
      }),
    ).toEqual(["close", "label"]);
  });

  // TEST_SCENARIO: a tool that does one thing yields no operation and is decided as the whole tool; the screen lists issue_write's six operations, and none for other tools, a name like a built-in property included.
  it("lists the operations of each tool", () => {
    expect(operationsOfCall("issue_read", { method: "get" })).toEqual([]);
    expect(operationsOfTool("issue_write")).toEqual([
      "close",
      "reopen",
      "assign",
      "label",
      "edit",
      "create",
    ]);
    expect(operationsOfTool("issue_read")).toEqual([]);
    expect(operationsOfTool("constructor")).toEqual([]);
  });
});
