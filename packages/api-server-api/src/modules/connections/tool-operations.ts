import shipped from "./tool-operations.json" with { type: "json" };
import {
  type ToolOperationCondition,
  ToolOperationsDefinition,
  UNKNOWN_OPERATION,
} from "./tool-operations-format.js";

export { UNKNOWN_OPERATION } from "./tool-operations-format.js";

export interface ToolOperations {
  operationsOfTool(tool: string): readonly string[];
  operationsOfCall(tool: string, args: unknown): string[];
}

interface OperationsOfOneTool {
  readonly names: readonly string[];
  readonly operations: readonly {
    readonly name: string;
    readonly when: ToolOperationCondition;
  }[];
  readonly unknown: ToolOperationCondition | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function keyOf(args: Record<string, unknown>, name: string): string | null {
  return Object.keys(args).find((key) => key.toLowerCase() === name) ?? null;
}

function isOneOf(
  args: Record<string, unknown>,
  name: string,
  words: readonly string[],
): boolean {
  const key = keyOf(args, name);
  if (key === null) return false;
  const value = args[key];
  return (
    typeof value === "string" && words.includes(value.trim().toLowerCase())
  );
}

function holds(
  condition: ToolOperationCondition,
  args: Record<string, unknown>,
): boolean {
  if ("present" in condition) return keyOf(args, condition.present) !== null;
  if ("equals" in condition)
    return isOneOf(args, condition.equals.argument, condition.equals.words);
  if ("all" in condition) return condition.all.every((c) => holds(c, args));
  if ("any" in condition) return condition.any.some((c) => holds(c, args));
  return !holds(condition.not, args);
}

/* UNIT_BOUNDARY_DESCRIPTION: the operations of each tool and of each call of it, read from tool operations written as data (`ToolOperationsDefinition`). A call's operations come from the shape of its arguments only: which arguments are present, and whether an argument's value is one of the words its tool lists, such as `method` and `state` of GitHub's `issue_write`. No other value is read, and none is kept: the answer holds only operation names from the data. A call does every operation whose condition holds, so one call can do several and each is decided. A call of a tool with operations that matches none, or matches the tool's unknown condition, is the unknown operation, which the rule for every other tool decides. A tool not in the data does one thing, yields none, and is decided as the whole tool. Keys and words are read in any letter case, as a server may match them either way; the body reader already refuses two keys that differ only in case. A Connection's Template could carry operations for its server in the same format, read through this same function. */
export function readToolOperations(definition: unknown): ToolOperations {
  const tools = new Map<string, OperationsOfOneTool>(
    Object.entries(ToolOperationsDefinition.parse(definition)).map(
      ([tool, { operations, unknown }]) => [
        tool,
        {
          names: Object.freeze(operations.map(({ name }) => name)),
          operations,
          unknown,
        },
      ],
    ),
  );
  return {
    operationsOfTool: (tool) => tools.get(tool)?.names ?? [],
    operationsOfCall: (tool, args) => {
      const known = tools.get(tool);
      if (known === undefined) return [];
      const record = isRecord(args) ? args : {};
      const operations = known.operations
        .filter(({ when }) => holds(when, record))
        .map(({ name }) => name);
      if (known.unknown !== undefined && holds(known.unknown, record))
        return [UNKNOWN_OPERATION, ...operations];
      return operations.length > 0 ? operations : [UNKNOWN_OPERATION];
    },
  };
}

const SHIPPED = readToolOperations(shipped);

/* UNIT_BOUNDARY_DESCRIPTION: the operations a tool does through its arguments, as `tool-operations.json` lists them, in the order the tool access screen shows them, or none for a tool that does one thing. A tool rule can be set for each of them. The unknown operation is not one of them: no rule names it. */
export function operationsOfTool(tool: string): readonly string[] {
  return SHIPPED.operationsOfTool(tool);
}

/* UNIT_BOUNDARY_DESCRIPTION: the operations one MCP tool call does, as `tool-operations.json` defines them for its tool (see `readToolOperations`). What an issue says is never read. Adding a tool's operations is a change to that file alone. */
export function operationsOfCall(tool: string, args: unknown): string[] {
  return SHIPPED.operationsOfCall(tool, args);
}
