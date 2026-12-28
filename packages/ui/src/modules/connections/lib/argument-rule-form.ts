import {
  type ArgumentExpression,
  argumentExpressionSchema,
  type ArgumentRule,
  type ArgumentValue,
  type ToolArgument,
  type ToolRule,
} from "api-server-api";
import { match } from "ts-pattern";
import { z } from "zod";

export type Operator = ArgumentExpression["operator"];

export const OPERATORS: Record<Operator, string> = {
  In: "is one of",
  NotIn: "is not one of",
  AnyIn: "has any of",
  AllIn: "has only",
  AnyNotIn: "does not have only",
  AllNotIn: "has none of",
  Exists: "exists",
  DoesNotExist: "does not exist",
};

export const VALUE_KINDS = {
  text: "Text",
  number: "Number",
  boolean: "True or false",
} as const;
export type ValueKind = keyof typeof VALUE_KINDS;

const ofOneValue = ["In", "NotIn"] as const;
const ofList = ["AnyIn", "AllIn", "AnyNotIn", "AllNotIn"] as const;
const ofPresence = ["Exists", "DoesNotExist"] as const;
const operatorNames = [...ofOneValue, ...ofList, ...ofPresence] as const;
const kindNames = ["text", "number", "boolean"] as const;

export function comparesValues(
  operator: Operator,
): operator is Exclude<Operator, (typeof ofPresence)[number]> {
  return operator !== "Exists" && operator !== "DoesNotExist";
}

const NOTES: Record<Operator, string> = {
  In: "",
  NotIn: "This also holds for a call without the argument.",
  AnyIn: "The other items of the list do not matter.",
  AllIn:
    "This also holds for an empty list, but not for a call without the argument.",
  AnyNotIn:
    "This holds when some item is another one, but not for a call without the argument.",
  AllNotIn:
    "This also holds for an empty list, but not for a call without the argument.",
  Exists: "This also holds for an argument sent as null.",
  DoesNotExist: "This does not hold for an argument sent as null.",
};

/* UNIT_BOUNDARY_DESCRIPTION: what the words of a comparison leave open, said beside it, or that it cannot tell calls apart, where the server says the argument is of a kind it does not compare. */
export function noteOf(
  operator: Operator,
  argument: ToolArgument | undefined,
): string {
  const type = argument?.type;
  const ofItems = ofList.some((name) => name === operator);
  if (
    !comparesValues(operator) ||
    !(type === "object" || (type === "list" && !ofItems))
  )
    return NOTES[operator];
  const holds = operator === "NotIn" ? "holds for every call" : "never holds";
  return `The server says this is ${type === "list" ? "a list" : "an object"}, so this ${holds}.`;
}

/* UNIT_BOUNDARY_DESCRIPTION: the comparisons that fit an argument by the kind the server says it has: a list by its items, an object only by whether it is there. All fit where the server says no kind. */
export function operatorsFor(
  argument: ToolArgument | undefined,
): readonly Operator[] {
  return match(argument?.type)
    .with(undefined, () => operatorNames)
    .with("list", () => [...ofList, ...ofPresence])
    .with("object", () => ofPresence)
    .otherwise(() => [...ofOneValue, ...ofPresence]);
}

/* UNIT_BOUNDARY_DESCRIPTION: the value a typed text stands for, or undefined when it is none of its kind. A text keeps its spaces and stays a text even where it looks like a number, because the gateway compares values by type. */
export function valueOf(
  text: string,
  kind: ValueKind,
): ArgumentValue | undefined {
  return match(kind)
    .with("text", () => text)
    .with("number", () => {
      const value = Number(text);
      return text.trim() !== "" && Number.isFinite(value) ? value : undefined;
    })
    .with("boolean", () => {
      const word = text.trim().toLowerCase();
      if (word === "true") return true;
      return word === "false" ? false : undefined;
    })
    .exhaustive();
}

const KIND_OF_VALUE: Record<ValueKind, string> = {
  text: "string",
  number: "number",
  boolean: "boolean",
};

const NOT_OF_KIND: Record<ValueKind, string> = {
  text: "text",
  number: "a number",
  boolean: "true or false",
};

/* UNIT_BOUNDARY_DESCRIPTION: whether a value has the kind of its condition. */
export function ofKind(value: ArgumentValue, kind: ValueKind): boolean {
  return typeof value === KIND_OF_VALUE[kind];
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a value of a condition may stay: it has the condition's kind, or the stored rule already held it, as a rule written elsewhere may compare values of several kinds. */
export function fitsKind(
  value: ArgumentValue,
  expression: Pick<ExpressionDraft, "kind" | "stored">,
): boolean {
  return ofKind(value, expression.kind) || expression.stored.includes(value);
}

const expressionDraft = z
  .object({
    key: z.string().regex(/\S/, "Name an argument"),
    operator: z.enum(operatorNames),
    values: z.array(z.union([z.string(), z.number(), z.boolean()])),
    kind: z.enum(kindNames),
    typed: z.string(),
    stored: z.array(z.union([z.string(), z.number(), z.boolean()])),
  })
  .superRefine((expression, context) => {
    const compares = comparesValues(expression.operator);
    const typed = expression.typed !== "";
    if (
      compares &&
      typed &&
      valueOf(expression.typed, expression.kind) === undefined
    )
      context.addIssue({
        code: "custom",
        path: ["typed"],
        message:
          expression.kind === "number"
            ? "This is not a number"
            : "Type true or false",
      });
    else if (
      compares &&
      expression.values.some((value) => !fitsKind(value, expression))
    )
      context.addIssue({
        code: "custom",
        path: ["typed"],
        message: `Remove the values that are not ${NOT_OF_KIND[expression.kind]}`,
      });
    else if (compares && !typed && expression.values.length === 0)
      context.addIssue({
        code: "custom",
        path: ["typed"],
        message: "Give at least one value",
      });
    else {
      const checked = argumentExpressionSchema.safeParse(
        expressionOf(expression),
      );
      const issue = checked.error?.issues[0];
      if (issue)
        context.addIssue({
          code: "custom",
          path: [issue.path[0] === "key" ? "key" : "typed"],
          message: issue.message,
        });
    }
  });

export const ruleDraft = z.object({
  rule: z.enum(["allow", "ask", "block"]),
  expressions: z.array(expressionDraft).min(1),
});
export type RuleDraft = z.infer<typeof ruleDraft>;
export type ExpressionDraft = RuleDraft["expressions"][number];

export const NEW_EXPRESSION: ExpressionDraft = {
  key: "",
  operator: "In",
  values: [],
  kind: "text",
  typed: "",
  stored: [],
};

/* UNIT_BOUNDARY_DESCRIPTION: whether a rule lets a forbidden value through when a call writes it another way: it blocks some values, or allows all but some. Values are compared exactly. An ask is read as the one of the two it is beside the tool's own rule. */
export function missesOtherSpellings(
  { rule, expressions }: RuleDraft,
  toolRule: ToolRule,
): boolean {
  const allows = rule === "allow" || (rule === "ask" && toolRule === "block");
  const gaps: readonly Operator[] = allows
    ? ["NotIn", "AnyNotIn", "AllNotIn"]
    : ["In", "AnyIn", "AllIn"];
  return expressions.some(({ operator }) => gaps.includes(operator));
}

/* UNIT_BOUNDARY_DESCRIPTION: the argument a condition names, where the server lists it. A space typed at an end does not hide it, though the form refuses such a name. */
export function argumentOf(
  key: string,
  known: readonly ToolArgument[],
): ToolArgument | undefined {
  return known.find((argument) => argument.name === key.trim());
}

/* UNIT_BOUNDARY_DESCRIPTION: the kind of the values an argument is compared with, where the server says one: for a list, the kind of its items. */
export function valueKindOf(
  argument: ToolArgument | undefined,
): ValueKind | undefined {
  const type = argument?.type === "list" ? argument.items : argument?.type;
  return type === "object" ? undefined : type;
}

/* UNIT_BOUNDARY_DESCRIPTION: a condition with its argument's name changed. A value typed for it is of the kind the server says the argument has. Where the server says none the owner chooses the kind, starting from text once a listed name is left. The values take the new kind as they do for a kind the owner changes. */
export function withKey(
  expression: ExpressionDraft,
  key: string,
  known: readonly ToolArgument[],
): ExpressionDraft {
  const listed = valueKindOf(argumentOf(key, known));
  const left = valueKindOf(argumentOf(expression.key, known));
  const kind = listed ?? (left ? "text" : expression.kind);
  return withKind({ ...expression, key }, kind);
}

/* UNIT_BOUNDARY_DESCRIPTION: a condition on an argument picked from the server's list. The comparison stays where the argument can have it. */
export function withPicked(
  expression: ExpressionDraft,
  key: string,
  known: readonly ToolArgument[],
): ExpressionDraft {
  const operators = operatorsFor(argumentOf(key, known));
  const operator = operators.includes(expression.operator)
    ? expression.operator
    : operators[0]!;
  return { ...withKey(expression, key, known), operator };
}

function draftOfExpression(
  expression: ArgumentExpression,
  known: readonly ToolArgument[],
): ExpressionDraft {
  const { key, operator } = expression;
  const values = "values" in expression ? expression.values : [];
  const [first] = values;
  const kind =
    typeof first === "number" || typeof first === "boolean"
      ? (typeof first as "number" | "boolean")
      : "text";
  const draft = withKey({ ...NEW_EXPRESSION, kind }, key, known);
  return { ...draft, operator, values, stored: values };
}

/* UNIT_BOUNDARY_DESCRIPTION: the form of a stored rule, or of a new one, which starts as the strictest rule that differs from the tool's own. */
export function draftOf(
  rule: ArgumentRule | undefined,
  toolRule: ToolRule,
  known: readonly ToolArgument[],
): RuleDraft {
  if (!rule)
    return {
      rule: toolRule === "block" ? "ask" : "block",
      expressions: [NEW_EXPRESSION],
    };
  return {
    rule: rule.rule,
    expressions: rule.matchExpressions.map((expression) =>
      draftOfExpression(expression, known),
    ),
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: a condition whose values all take the kind the owner changes to, where they can: 500 becomes the text "500", and the text "500" the number 500. A value that cannot take it stays as it was, so the form refuses it until the owner removes it, unless the stored rule held it. */
export function withKind(
  expression: ExpressionDraft,
  kind: ValueKind,
): ExpressionDraft {
  const converted = expression.values.map((value) =>
    ofKind(value, kind) ? value : (valueOf(String(value), kind) ?? value),
  );
  return { ...expression, kind, values: [...new Set(converted)] };
}

export function withTypedValue(expression: ExpressionDraft): ExpressionDraft {
  if (expression.typed === "") return expression;
  const value = valueOf(expression.typed, expression.kind);
  if (value === undefined) return expression;
  return {
    ...expression,
    typed: "",
    values: expression.values.includes(value)
      ? expression.values
      : [...expression.values, value],
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: a condition with the value the owner adds: the one they typed, or the empty text when they typed nothing and the condition compares text. */
export function withAddedValue(expression: ExpressionDraft): ExpressionDraft {
  if (expression.typed !== "" || expression.kind !== "text")
    return withTypedValue(expression);
  return expression.values.includes("")
    ? expression
    : { ...expression, values: [...expression.values, ""] };
}

function expressionOf(draft: ExpressionDraft): ArgumentExpression {
  const { key, operator } = draft;
  return comparesValues(operator)
    ? { key, operator, values: withTypedValue(draft).values }
    : { key, operator };
}

/* UNIT_BOUNDARY_DESCRIPTION: the rule a filled form stands for. The form accepts no condition the api-server would refuse. */
export function ruleOf({ rule, expressions }: RuleDraft): ArgumentRule {
  return { matchExpressions: expressions.map(expressionOf), rule };
}
