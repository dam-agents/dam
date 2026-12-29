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
  withAddedValue,
  withKey,
  withKind,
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
    [{ typed: "42", kind: "number", values: [7] }, [7, 42]],
    [
      { kind: "number", values: ["42"] },
      "Remove the values that are not a number",
    ],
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

  // TEST_SCENARIO: the owner adds "500" as text, then sees the argument takes numbers and changes the kind. Every value of the condition takes the new kind where it can, and one that cannot stays as it was, so the form refuses it.
  it("gives every value of a condition the kind the owner changes to", () => {
    const changed = (values: unknown[], kind: ExpressionDraft["kind"]) =>
      withKind(filled({ values: values as ExpressionDraft["values"] }), kind);
    expect(changed(["500", 500, "abc"], "number").values).toEqual([500, "abc"]);
    expect(changed([500, true], "text").values).toEqual(["500", "true"]);
    expect(changed(["True", 1], "boolean").values).toEqual([true, 1]);
    expect(changed(["500"], "number").kind).toBe("number");
  });

  // TEST_SCENARIO: the owner types a name the server does not list and adds "42" as text, then picks the listed argument that takes numbers, and later leaves it again. The values take the kind the name gives, where they can, as they would for a kind the owner changes.
  it("gives the values the kind a new name gives", () => {
    const typed = filled({ key: "numbe", values: ["42", "abc"] });
    const picked = withKey(typed, "number", KNOWN);
    expect(picked.values).toEqual([42, "abc"]);
    expect(withKey(picked, "number_ref", KNOWN).values).toEqual(["42", "abc"]);
    expect(withKey(typed, "other", KNOWN).values).toEqual(["42", "abc"]);
  });

  // TEST_SCENARIO: a rule written with the CLI compares values of several kinds. The form keeps it as it is, while a value of another kind added in the form is refused.
  it("keeps the stored values of a condition whatever their kind", () => {
    for (const values of [
      ["C1", 42],
      [42, "C1"],
      ["x", true],
    ]) {
      const matchExpressions = [{ key: "to", operator: "In" as const, values }];
      const stored = { matchExpressions, rule: "allow" as const };
      const read = ruleDraft.safeParse(draftOf(stored, "ask", KNOWN));
      expect(read.success).toBe(true);
      expect(ruleOf(read.data!)).toEqual(stored);
    }
    const stored = {
      matchExpressions: [
        { key: "to", operator: "In" as const, values: ["C1"] },
      ],
      rule: "allow" as const,
    };
    const draft = draftOf(stored, "ask", KNOWN);
    const added = { ...draft.expressions[0]!, values: ["C1", 42] };
    expect(
      ruleDraft.safeParse({ ...draft, expressions: [added] }).success,
    ).toBe(false);
  });

  // TEST_SCENARIO: the owner adds with nothing typed. A text condition gets the empty text, once; a number or a boolean gets nothing.
  it("adds the empty text only where a condition compares text", () => {
    const added = (kind: ExpressionDraft["kind"], values = [] as string[]) =>
      withAddedValue(filled({ kind, values })).values;
    expect(added("text")).toEqual([""]);
    expect(added("text", [""])).toEqual([""]);
    expect(added("number")).toEqual([]);
    expect(added("boolean")).toEqual([]);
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
