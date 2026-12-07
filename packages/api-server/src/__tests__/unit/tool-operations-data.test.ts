// TEST_OVERVIEW: a tool's operations are data in the `ToolOperationsDefinition` format: each operation names the condition on the call's arguments under which a call does it, a condition is an argument present, an argument's value among a few words, or all, any or none of other conditions, and the schema refuses a definition that is not one. GitHub's `issue_write` ships as such data, a tool defined only in data gets its operations with no code, and the answer never holds an argument's value.
import { describe, expect, it } from "vitest";
import {
  operationNamesOf,
  readToolOperations,
  shippedToolOperationsWith,
  ToolOperationsDefinition,
  UNKNOWN_OPERATION,
} from "api-server-api";

const { operationsOfCall } = shippedToolOperationsWith();

const TICKET_WRITE = {
  ticket_write: {
    operations: [
      {
        name: "resolve",
        when: { equals: { argument: "action", words: ["resolve", "done"] } },
      },
      {
        name: "assign",
        when: {
          all: [
            { equals: { argument: "action", words: ["update"] } },
            { present: "owner" },
          ],
        },
      },
      {
        name: "comment",
        when: { any: [{ present: "comment" }, { present: "note" }] },
      },
    ],
  },
};

describe("tool operations as data", () => {
  // TEST_SCENARIO: a definition the format does not describe is refused before any call is read: an unknown condition, an operation named "unknown", two operations of one name, a tool with no operations, an empty word list, and a word or argument name not trimmed and in lower case.
  it("refuses a malformed definition", () => {
    const tool = (operations: unknown, extra: object = {}) => ({
      t: { operations, ...extra },
    });
    const malformed = [
      tool([{ name: "x", when: { matches: "method" } }]),
      tool([{ name: "x", when: { present: "a", not: { present: "b" } } }]),
      tool([{ name: UNKNOWN_OPERATION, when: { present: "a" } }]),
      tool([
        { name: "x", when: { present: "a" } },
        { name: "x", when: { present: "b" } },
      ]),
      tool([]),
      tool([{ name: "x", when: { equals: { argument: "a", words: [] } } }]),
      tool([
        { name: "x", when: { equals: { argument: "a", words: ["Close"] } } },
      ]),
      tool([{ name: "x", when: { present: " a" } }]),
      tool([{ name: "x", when: { all: [] } }]),
      tool([{ name: "x" }]),
      tool([{ name: "x", when: { present: "a" } }], { unknown: {} }),
      { t: { operations: [{ name: "x", when: { present: "a" } }], more: 1 } },
      [],
    ];
    for (const definition of malformed) {
      expect(ToolOperationsDefinition.safeParse(definition).success).toBe(
        false,
      );
      expect(() => readToolOperations(definition)).toThrow();
    }
    expect(ToolOperationsDefinition.safeParse(TICKET_WRITE).success).toBe(true);
  });

  // TEST_SCENARIO: a tool that ships with no code of its own, only data, gets its operations: a word chooses one, a present argument another, a call can do several, a call that matches none is the unknown operation, and a tool the data does not name yields none.
  it("gives a tool defined only in data its operations", () => {
    const tools = readToolOperations(TICKET_WRITE);
    expect(tools.operationsOfTool("ticket_write")).toEqual([
      "resolve",
      "assign",
      "comment",
    ]);
    expect(
      tools.operationsOfCall("ticket_write", { Action: " DONE " }),
    ).toEqual(["resolve"]);
    expect(
      tools.operationsOfCall("ticket_write", {
        action: "update",
        owner: "ann",
        note: "n",
      }),
    ).toEqual(["assign", "comment"]);
    expect(
      tools.operationsOfCall("ticket_write", { action: "update" }),
    ).toEqual([UNKNOWN_OPERATION]);
    expect(tools.operationsOfCall("ticket_write", undefined)).toEqual([
      UNKNOWN_OPERATION,
    ]);
    expect(tools.operationsOfCall("issue_write", { method: "create" })).toEqual(
      [],
    );
    expect(tools.operationsOfTool("constructor")).toEqual([]);
  });

  // TEST_SCENARIO: a client reads a Connection's operations as names by tool, as the Connection's view carries them. A tool they name gives its operations in order; a tool they do not name, one named like a property every object has among them, gives none.
  it("reads the names of a Connection's operations by tool", () => {
    const { names } = shippedToolOperationsWith(TICKET_WRITE);
    expect(operationNamesOf(names, "ticket_write")).toEqual([
      "resolve",
      "assign",
      "comment",
    ]);
    expect(operationNamesOf(names, "issue_write")).toHaveLength(6);
    for (const tool of ["issue_read", "constructor", "__proto__", "toString"])
      expect(operationNamesOf(names, tool)).toEqual([]);
  });

  // TEST_SCENARIO: only the values of the arguments a word condition names are read, and only to compare them with the listed words; the answer holds only operation names, never an argument's value, whatever the title, body or labels say.
  it("never reads or keeps an argument value other than the listed words", () => {
    const read: string[] = [];
    const args = new Proxy(
      {
        method: "update",
        state: "closed",
        title: "secret title",
        body: "secret body",
        labels: ["secret label"],
      } as Record<string, unknown>,
      {
        get(target, key, receiver) {
          if (typeof key === "string") read.push(key);
          return Reflect.get(target, key, receiver) as unknown;
        },
      },
    );
    const operations = operationsOfCall("issue_write", args);
    expect(operations).toEqual(["close", "label", "edit"]);
    expect(new Set(read)).toEqual(new Set(["method", "state"]));
    expect(JSON.stringify(operations)).not.toContain("secret");
    expect(
      readToolOperations(TICKET_WRITE).operationsOfCall("ticket_write", {
        action: "secret",
        comment: "secret",
      }),
    ).toEqual(["comment"]);
  });
});
