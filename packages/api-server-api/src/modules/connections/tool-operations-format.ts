import { z } from "zod";

export const UNKNOWN_OPERATION = "unknown";

export type ToolOperationCondition =
  | { readonly present: string }
  | {
      readonly equals: {
        readonly argument: string;
        readonly words: readonly string[];
      };
    }
  | { readonly all: readonly ToolOperationCondition[] }
  | { readonly any: readonly ToolOperationCondition[] }
  | { readonly not: ToolOperationCondition };

const canonical = (word: string) => word === word.trim().toLowerCase();

const ArgumentName = z
  .string()
  .min(1)
  .refine(canonical, "an argument name is written trimmed and in lower case");

const Word = z
  .string()
  .min(1)
  .refine(canonical, "a word is written trimmed and in lower case");

const Condition: z.ZodType<ToolOperationCondition> = z.lazy(() =>
  z.union([
    z.strictObject({ present: ArgumentName }),
    z.strictObject({
      equals: z.strictObject({
        argument: ArgumentName,
        words: z.array(Word).min(1),
      }),
    }),
    z.strictObject({ all: z.array(Condition).min(1) }),
    z.strictObject({ any: z.array(Condition).min(1) }),
    z.strictObject({ not: Condition }),
  ]),
);

const OperationName = z
  .string()
  .min(1)
  .refine(
    (name) => name !== UNKNOWN_OPERATION,
    `"${UNKNOWN_OPERATION}" is the operation of a call that matches none`,
  );

const ToolOperationsOfTool = z.strictObject({
  operations: z
    .array(z.strictObject({ name: OperationName, when: Condition }))
    .min(1)
    .refine(
      (operations) =>
        new Set(operations.map(({ name }) => name)).size === operations.length,
      "each operation of a tool has its own name",
    ),
  unknown: Condition.optional(),
});

/* UNIT_BOUNDARY_DESCRIPTION: the format a tool's operations are written in, as data: for each tool by name, its operations in the order the tool access screen shows them, each with the condition on the call's arguments under which the call does it, and an optional condition under which the call is the unknown operation, such as a word of `state` the tool does not have. A condition is that an argument is present, that its value is one of a few words, or all, any or none of other conditions. Words and argument names are written trimmed and in lower case, as a call is read in any case. A call does every operation whose condition holds, and one that matches none is the unknown operation, so the unknown operation is never a name here. */
export const ToolOperationsDefinition = z.record(
  z.string().min(1),
  ToolOperationsOfTool,
);
export type ToolOperationsDefinition = z.infer<typeof ToolOperationsDefinition>;
