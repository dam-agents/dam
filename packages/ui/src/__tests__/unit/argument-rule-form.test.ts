// TEST_OVERVIEW: what the form for a rule on some calls of a tool makes of what the owner fills in. A value keeps its kind, so 42 and "42" stay apart, a rule the api-server would refuse is refused with a reason, and the form says what a comparison leaves open.
import type { ToolArgument } from "api-server-api";
import { describe, expect, it } from "vitest";

import {
  draftOf,
  type ExpressionDraft,
  missesOtherSpellings,
  NEW_EXPRESSION,
  noteOf,
  type Operator,
  OPERATORS,
  operatorsFor,
  ruleDraft,
  ruleOf,
  withKey,
  withPicked,
} from "../../modules/connections/lib/argument-rule-form.js";

const required = false;
const KNOWN: ToolArgument[] = [
  { name: "number", type: "number", required },
  { name: "ids", type: "list", items: "number", required },
  { name: "parent", type: "object", required },
  { name: "id", required },
];
const named = (key: string) => KNOWN.find(({ name }) => name === key);
const filled = (fields: Partial<ExpressionDraft>): ExpressionDraft => ({
  ...NEW_EXPRESSION,
  key: "a",
  ...fields,
});
const all = Object.keys(OPERATORS) as Operator[];

describe("the form of a rule for some calls", () => {
  // TEST_SCENARIO: the owner fills in one condition and keeps the rule, with the last value typed but not added. It becomes an expression with its values by kind, or is refused with what to change.
  it.each<[Partial<ExpressionDraft>, unknown]>([
    [{ typed: " x " }, [" x "]],
    [{ typed: "42", kind: "number", values: ["42"] }, ["42", 42]],
    [{ typed: "x", values: ["x"] }, ["x"]],
    [{ typed: "True ", kind: "boolean" }, [true]],
    [{ typed: "x", operator: "Exists" }, undefined],
    [{ key: " " }, "Name an argument"],
    [{ key: "a ", typed: "x" }, "no space at either end"],
    [{ key: "café", typed: "x" }, "only plain ASCII"],
    [{}, "Give at least one value"],
    [{ typed: "4x", kind: "number" }, "This is not a number"],
    [{ typed: "yes", kind: "boolean" }, "Type true or false"],
    [{ typed: "9007199254740993", kind: "number" }, "a whole number"],
  ])("reads %j", (fields, expected) => {
    const expressions = [filled(fields)];
    const read = ruleDraft.safeParse({ rule: "ask", expressions });
    if (typeof expected === "string")
      expect(read.error?.issues[0]?.message).toContain(expected);
    else
      expect(ruleOf(read.data!)).toEqual({
        matchExpressions: [
          {
            key: "a",
            operator: fields.operator ?? "In",
            ...(expected ? { values: expected } : {}),
          },
        ],
        rule: "ask",
      });
  });

  // TEST_SCENARIO: values are compared exactly, so a rule that blocks some values, or allows all but some, misses a value written another way. An ask is one of the two, by the tool's own rule. The form says so for these comparisons and for no other.
  it("knows when a value written another way gets around the rule", () => {
    const missed = (...[rule, own]: ("allow" | "ask" | "block")[]) =>
      all.filter((operator) =>
        missesOtherSpellings(
          { rule: rule!, expressions: [filled({ operator })] },
          own!,
        ),
      );
    for (const [rule, own] of [
      ["block", "ask"],
      ["ask", "allow"],
    ] as const)
      expect(missed(rule, own)).toEqual(["In", "AnyIn", "AllIn"]);
    for (const [rule, own] of [
      ["allow", "ask"],
      ["ask", "block"],
    ] as const)
      expect(missed(rule, own)).toEqual(["NotIn", "AnyNotIn", "AllNotIn"]);
  });

  // TEST_SCENARIO: the owner picks an argument. The comparisons offered fit the kind the server says it has, and the one chosen before stays where it fits.
  it("offers the comparisons that fit an argument", () => {
    const lists = ["AnyIn", "AllIn", "AnyNotIn", "AllNotIn"];
    const presence = ["Exists", "DoesNotExist"];
    expect(operatorsFor(named("ids"))).toEqual([...lists, ...presence]);
    expect(operatorsFor(named("parent"))).toEqual(presence);
    expect(operatorsFor(named("number"))).toEqual(["In", "NotIn", ...presence]);
    expect([...operatorsFor(named("id"))].sort()).toEqual([...all].sort());
    const chosen = filled({ operator: "NotIn" });
    expect(withPicked(chosen, "number", KNOWN).operator).toBe("NotIn");
    expect(withPicked(chosen, "ids", KNOWN).operator).toBe("AnyIn");
  });

  // TEST_SCENARIO: a value is typed as the kind the server says the argument has, for a list the kind of its items. Where it says none, the kind the owner chose or the stored values have stays, but not one a name passed through on its way.
  it("starts a value from the kind of its argument", () => {
    const kindOf = (key: string, from: Partial<ExpressionDraft> = {}) =>
      withKey(filled(from), key, KNOWN).kind;
    expect(kindOf("number ")).toBe("number");
    expect(kindOf("ids")).toBe("number");
    expect(kindOf("number_ref", { key: "number", kind: "number" })).toBe(
      "text",
    );
    expect(kindOf("other", { kind: "number" })).toBe("number");
    const stored = { key: "id", operator: "In" as const, values: [42] };
    const rule = { matchExpressions: [stored], rule: "allow" as const };
    expect(draftOf(rule, "ask", KNOWN).expressions[0]?.kind).toBe("number");
    expect(draftOf(undefined, "ask", KNOWN).rule).toBe("block");
    expect(draftOf(undefined, "block", KNOWN).rule).toBe("ask");
  });

  // TEST_SCENARIO: a comparison leaves something open, or can tell no calls apart, since the server says the argument is a list or an object.
  it.each<[Operator, string, string]>([
    ["NotIn", "number", "also holds for a call without the argument"],
    ["AnyIn", "ids", "The other items of the list do not matter"],
    ["In", "ids", "a list, so this never holds"],
    ["NotIn", "ids", "a list, so this holds for every call"],
    ["AnyIn", "parent", "an object, so this never holds"],
  ])("says what %s leaves open on %s", (operator, key, note) => {
    expect(noteOf(operator, named(key))).toContain(note);
  });
});
