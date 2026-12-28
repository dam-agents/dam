import { z } from "zod";

// UNIT_BOUNDARY_DESCRIPTION: what an Agent may do with one tool of an MCP Connection: `allow` sends the call, `ask` holds it until someone answers it, and `block` refuses it.
export const toolRule = z.enum(["allow", "ask", "block"]);
export type ToolRule = z.infer<typeof toolRule>;

const MAX_NAME_LENGTH = 256;
const MAX_REASON = 300;

const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;
const HALF_CHARACTER = /\p{Surrogate}/u;

const plainText = z
  .string()
  .max(MAX_NAME_LENGTH, `at most ${MAX_NAME_LENGTH} characters`)
  .refine((text) => !CONTROL_CHARACTER.test(text), "no control characters")
  .refine((text) => !HALF_CHARACTER.test(text), "not a whole character");

const PLAIN_ASCII = /^[\x20-\x7e]*$/;

const argumentName = plainText
  .min(1)
  .refine((name) => name === name.trim(), "no space at either end")
  .refine((name) => PLAIN_ASCII.test(name), "only plain ASCII characters");

export const argumentValue = z.union([
  plainText,
  z
    .number()
    .refine(
      (value) => !Number.isInteger(value) || Number.isSafeInteger(value),
      "a whole number this large is not read exactly",
    ),
  z.boolean(),
]);
export type ArgumentValue = z.infer<typeof argumentValue>;

// UNIT_BOUNDARY_DESCRIPTION: one expression about an argument of a tool call, in the form and with the meaning of Kubernetes `matchExpressions`. `key` is the argument. `In` holds when its value is one of `values`, and `NotIn` when it is none of them, a call without the argument included. `Exists` and `DoesNotExist` say whether the call has the argument. Values are compared exactly and by type, so the number 42 is not the text "42", and a list or an object is never one of the values. The operators for lists have the names and the meaning of Kyverno's, without its wildcards and ranges: `AnyIn` holds when some item is one of `values`, `AnyNotIn` when some item is not, `AllIn` when every item is, and `AllNotIn` when none is. An empty list satisfies the two `All` operators. A single value counts there as a list of one, and for a missing argument, a null or an object none of the four holds.
export const argumentExpression = z.discriminatedUnion("operator", [
  z.strictObject({
    key: argumentName,
    operator: z.enum(["In", "NotIn", "AnyIn", "AllIn", "AnyNotIn", "AllNotIn"]),
    values: z.array(argumentValue).min(1),
  }),
  z.strictObject({
    key: argumentName,
    operator: z.enum(["Exists", "DoesNotExist"]),
  }),
]);
export type ArgumentExpression = z.infer<typeof argumentExpression>;

// UNIT_BOUNDARY_DESCRIPTION: a rule for some calls of a tool, chosen by their arguments: it is for a call for which every expression holds. It says nothing about an argument it does not name.
export const argumentRule = z.strictObject({
  matchExpressions: z.array(argumentExpression).min(1),
  rule: toolRule,
});
export type ArgumentRule = z.infer<typeof argumentRule>;

const toolEntry = z.union([
  toolRule,
  z.strictObject({
    rule: toolRule.optional(),
    when: z.array(argumentRule).optional(),
  }),
]);
type StoredToolEntry = z.infer<typeof toolEntry>;

// UNIT_BOUNDARY_DESCRIPTION: the tool access of one Agent on one MCP Connection, kept on the grant. `read` is the rule of the read tools and `write` the rule of every other tool, a tool the stored list does not name included. `overrides` names the tools that differ from their group: by a rule of their own, by rules for some of their calls (`when`), or both. A tool with no rule of its own follows its group. A rule alone is written as its word, the short form of an entry with only a `rule`; read an entry with `toolEntryOf`, which gives one form. Of the `when` rules that match a call the strictest holds, in any order, and a call none matches gets the tool's rule.
export const grantToolAccess = z.object({
  read: toolRule,
  write: toolRule,
  overrides: z.record(z.string(), toolEntry),
});
export type GrantToolAccess = z.infer<typeof grantToolAccess>;

export interface ToolEntry {
  readonly rule?: ToolRule;
  readonly when: readonly ArgumentRule[];
}

const FOLLOWS_GROUP: ToolEntry = { when: [] };

function entryOf(stored: StoredToolEntry): ToolEntry {
  if (typeof stored === "string") return { rule: stored, when: [] };
  return { ...stored, when: stored.when ?? [] };
}

// UNIT_BOUNDARY_DESCRIPTION: what a tool access says about one tool, in one form whatever form it is stored in. It reads only the overrides' own keys, so a tool named like a built-in property of an object, such as `toString`, has no entry by accident.
export function toolEntryOf(access: GrantToolAccess, tool: string): ToolEntry {
  return Object.prototype.hasOwnProperty.call(access.overrides, tool)
    ? entryOf(access.overrides[tool]!)
    : FOLLOWS_GROUP;
}

function storedEntry({ rule, when }: ToolEntry): StoredToolEntry | undefined {
  if (when.length > 0) return { ...(rule && { rule }), when: [...when] };
  return rule;
}

// UNIT_BOUNDARY_DESCRIPTION: the same tool access with every tool's entry changed. An entry with neither a rule nor argument rules says nothing, so it is dropped.
export function withToolEntries(
  access: GrantToolAccess,
  change: (entry: ToolEntry, tool: string) => ToolEntry,
): GrantToolAccess {
  const overrides = Object.entries(access.overrides).flatMap(
    ([tool, stored]) => {
      const next = storedEntry(change(entryOf(stored), tool));
      return next === undefined ? [] : [[tool, next] as const];
    },
  );
  return { ...access, overrides: Object.fromEntries(overrides) };
}

export function withToolEntry(
  access: GrantToolAccess,
  tool: string,
  entry: ToolEntry,
): GrantToolAccess {
  const { [tool]: _, ...others } = access.overrides;
  const next = storedEntry(entry);
  return {
    ...access,
    overrides: next === undefined ? others : { ...others, [tool]: next },
  };
}

// UNIT_BOUNDARY_DESCRIPTION: a tool access as it is stored: a tool's own rule equal to the rule of its group says nothing, so it is dropped, and the tool follows its group. Its argument rules stay.
export function withoutGroupRules(
  access: GrantToolAccess,
  readTools: readonly string[],
): GrantToolAccess {
  return withToolEntries(access, ({ rule, when }, tool) =>
    rule === (readTools.includes(tool) ? access.read : access.write)
      ? { when }
      : { rule, when },
  );
}

// UNIT_BOUNDARY_DESCRIPTION: the tool access a grant has on a Restricted Agent: every call of a tool that is not a read tool asks where a rule would allow it, so no write through a tool goes without its owner's approval, whatever the grant stores. A read tool keeps its rules, and so does a block.
export function writesAsk(
  access: GrantToolAccess,
  readTools: readonly string[],
): GrantToolAccess {
  const ask = (rule: ToolRule): ToolRule => (rule === "allow" ? "ask" : rule);
  return withToolEntries(
    { ...access, write: ask(access.write) },
    (entry, tool) =>
      readTools.includes(tool)
        ? entry
        : {
            ...(entry.rule && { rule: ask(entry.rule) }),
            when: entry.when.map((given) => ({
              ...given,
              rule: ask(given.rule),
            })),
          },
  );
}

export function rulesOfEntry({ rule, when }: ToolEntry): readonly ToolRule[] {
  return [...(rule ? [rule] : []), ...when.map((given) => given.rule)];
}

// UNIT_BOUNDARY_DESCRIPTION: whether a tool that does not read can run without asking: the write group allows, so a tool the server adds later runs at once, or a tool that is not a read tool has its own allow, for every call or for some.
export function writesWithoutAsking(
  access: GrantToolAccess,
  readTools: readonly string[],
): boolean {
  if (access.write === "allow") return true;
  return Object.keys(access.overrides).some(
    (tool) =>
      !readTools.includes(tool) &&
      rulesOfEntry(toolEntryOf(access, tool)).includes("allow"),
  );
}

function wordsOfList(values: readonly ArgumentValue[]): string {
  return values.map((value) => JSON.stringify(value)).join(", ");
}

function wordsOfValues(values: readonly ArgumentValue[]): string {
  const words = wordsOfList(values);
  return values.length === 1 ? words : `one of ${words}`;
}

function wordsOfExpression(expression: ArgumentExpression): string {
  const { key } = expression;
  switch (expression.operator) {
    case "In":
      return `${key} is ${wordsOfValues(expression.values)}`;
    case "NotIn":
      return `${key} is not ${wordsOfValues(expression.values)}`;
    case "AnyIn":
      return `${key} has any of ${wordsOfList(expression.values)}`;
    case "AllIn":
      return `${key} has only ${wordsOfList(expression.values)}`;
    case "AnyNotIn":
      return `${key} does not have only ${wordsOfList(expression.values)}`;
    case "AllNotIn":
      return `${key} has none of ${wordsOfList(expression.values)}`;
    case "Exists":
      return `${key} exists`;
    case "DoesNotExist":
      return `${key} does not exist`;
  }
}

// UNIT_BOUNDARY_DESCRIPTION: the expressions of an argument rule in words, for its owner, such as `state is "closed" and repo is not "my-notes"`. A text value is in quotes, so the number 42 and the text "42" read differently.
export function wordsOfExpressions(
  expressions: readonly ArgumentExpression[],
): string {
  return expressions.map(wordsOfExpression).join(" and ");
}

// UNIT_BOUNDARY_DESCRIPTION: why a held call asks, for its owner: the expressions of the argument rule that made it ask, cut at 300 characters, or null when the rule of the whole tool did.
export function asksBecause(
  by: readonly ArgumentExpression[] | undefined,
): string | null {
  if (!by || by.length === 0) return null;
  const words = [...`Asks when ${wordsOfExpressions(by)}`];
  return words.length > MAX_REASON
    ? `${words.slice(0, MAX_REASON - 1).join("")}…`
    : words.join("");
}

// UNIT_BOUNDARY_DESCRIPTION: one argument a tool of an MCP server says it takes, as the owner picks it for an argument rule: its name, the kind of value it takes when the server says one, the values it, or each item of a list, is limited to, for a list the kind of its items when the server says one, and whether every call must carry it.
export const toolArgument = z.object({
  name: argumentName,
  type: z.enum(["text", "number", "boolean", "list", "object"]).optional(),
  items: z.enum(["text", "number", "boolean"]).optional(),
  values: z.array(argumentValue).min(1).optional(),
  required: z.boolean(),
});
export type ToolArgument = z.infer<typeof toolArgument>;
