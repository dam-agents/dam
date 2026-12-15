import shipped from "./tool-operations.json" with { type: "json" };
import {
  type ToolOperationCondition,
  ToolOperationsDefinition,
  UNKNOWN_OPERATION,
} from "./tool-operations-format.js";

export { UNKNOWN_OPERATION } from "./tool-operations-format.js";

/* UNIT_BOUNDARY_DESCRIPTION: the operations of each tool by name, as a client reads them for one Connection: a tool it does not name does one thing. Read it with `operationNamesOf`, which never reads a name an object has from its prototype. */
export type ToolOperationNames = Readonly<Record<string, readonly string[]>>;

export interface ToolOperations {
  operationsOfTool(tool: string): readonly string[];
  operationsOfCall(tool: string, args: unknown): string[];
  readonly names: ToolOperationNames;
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

/* UNIT_BOUNDARY_DESCRIPTION: the operations of each tool and of each call of it, read from tool operations written as data (`ToolOperationsDefinition`). A call's operations come from the shape of its arguments only: which arguments are present, and whether an argument's value is one of the words its tool lists, such as `method` and `state` of GitHub's `issue_write`. No other value is read, and none is kept: the answer holds only operation names from the data. A call does every operation whose condition holds, so one call can do several and each is decided. A call of a tool with operations that matches none, or matches the tool's unknown condition, is the unknown operation, which the rule for every other tool decides. A tool not in the data does one thing, yields none, and is decided as the whole tool. Keys and words are read in any letter case, as a server may match them either way; the body reader already refuses two keys that differ only in case. A Connection's Template carries operations for its server in the same format, read through `shippedToolOperationsWith`. */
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
    names: Object.freeze(
      Object.fromEntries([...tools].map(([tool, { names }]) => [tool, names])),
    ),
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

const SHIPPED_DEFINITION = ToolOperationsDefinition.parse(shipped);
const SHIPPED = readToolOperations(SHIPPED_DEFINITION);

/* UNIT_BOUNDARY_DESCRIPTION: the operations of one Connection's tools: those `tool-operations.json` ships, with the Template's own definition, in the same format, over them. A tool the Template defines takes the Template's operations in place of the shipped ones; every other tool keeps what ships. With no definition of its own, as for a custom MCP server, a Connection gets the shipped operations alone. A definition the format refuses throws. */
export function shippedToolOperationsWith(own?: unknown): ToolOperations {
  if (own === undefined) return SHIPPED;
  return readToolOperations(
    Object.fromEntries([
      ...Object.entries(SHIPPED_DEFINITION),
      ...Object.entries(ToolOperationsDefinition.parse(own)),
    ]),
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: the operations one tool does in the names a client read for its Connection (`ToolOperations.names`), or none for a tool they do not name. A tool named like a property every object has, such as `constructor`, is a tool like any other. */
export function operationNamesOf(
  names: ToolOperationNames,
  tool: string,
): readonly string[] {
  return Object.prototype.hasOwnProperty.call(names, tool)
    ? (names[tool] ?? [])
    : [];
}
