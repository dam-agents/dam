// TEST_OVERVIEW: the arguments a tool takes, read from the input schema its MCP server sends, for the owner to pick from. Any schema is taken, however it is written, and only what a rule can compare is kept.
import type { ToolArgument } from "api-server-api";
import { expect, it } from "vitest";
import { toolArgumentsOf } from "../../modules/connections/domain/tool-arguments.js";

const values = (count: number) => Array.from({ length: count }, (_, i) => i);

// TEST_SCENARIO: a server describes one argument: an enum, one that may be null, lists of values, of numbers and of lists, and an object, whose fields are left out. Then in ways nobody expects: a kind named like a property every object has, more values than an owner could pick from, or one no rule can hold, which are left out rather than cut.
it.each<[unknown, Partial<ToolArgument>]>([
  [
    { type: "string", enum: ["a", null] },
    { type: "text", values: ["a"] },
  ],
  [{ type: ["integer", "null"] }, { type: "number" }],
  [{ anyOf: [{ type: "boolean" }, { type: "null" }] }, { type: "boolean" }],
  [
    { type: "array", items: { enum: ["a"] } },
    { type: "list", values: ["a"] },
  ],
  [
    { type: "array", items: { oneOf: [{ type: "null" }, { type: "number" }] } },
    { type: "list", items: "number" },
  ],
  [{ type: "array", items: { type: "array" } }, { type: "list" }],
  [{ type: "object", properties: { id: {} } }, { type: "object" }],
  [{ const: true }, { values: [true] }],
  [{ type: "constructor", enum: "x" }, {}],
  [{ enum: values(50) }, { values: values(50) }],
  [{ enum: values(51) }, {}],
  [{ enum: ["x", { k: 1 }] }, {}],
  [true, {}],
])("reads %j", (property, expected) => {
  expect(toolArgumentsOf({ properties: { a: property } })).toEqual([
    { name: "a", required: false, ...expected },
  ]);
});

// TEST_SCENARIO: a server sends no schema, or lists in place of objects, then a schema with a required argument, a name with a control character, and far too many arguments.
it("keeps a bounded part of any schema", () => {
  for (const schema of [undefined, null, "x", [], {}, { properties: [] }])
    expect(toolArgumentsOf(schema)).toEqual([]);
  const properties = { a: {}, "b\n": {}, c: {} };
  expect(toolArgumentsOf({ properties, required: ["a"] })).toEqual([
    { name: "a", required: true },
    { name: "c", required: false },
  ]);
  const many = Object.fromEntries(values(300).map((i) => [`a${i}`, {}]));
  expect(toolArgumentsOf({ properties: many })).toHaveLength(200);
});
